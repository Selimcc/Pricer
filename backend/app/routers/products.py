from collections import Counter
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import get_db
from app.models import PriceObservation, Product, Store
from app.routers.deps import api_error, clean_ean, read_image, require_product, resolve_product, store_public_photo
from app.schemas import ProductCreate, ProductOut
from app.schemas.schemas import USER_ID_PATTERN
from app.services import currencies, equivalents, geo, osm, pricing
from app.services.providers import sync_product_prices
from app.services.quantity import parse_quantity

router = APIRouter(prefix="/products", tags=["Produits"])

FALLBACK_RADIUS_KM = 50
FALLBACK_MAX_AGE_DAYS = 365
# Autres enseignes : jusqu'où on va chercher le prix d'une enseigne absente autour de l'utilisateur
OTHER_CHAINS_RADIUS_KM = 50


@router.get("/search", response_model=list[ProductOut])
def search_products(q: str = Query(..., min_length=2, max_length=80), limit: int = Query(15, ge=1, le=50),
                    db: Session = Depends(get_db)):
    """Recherche texte dans les produits déjà connus (scannés par quelqu'un)."""
    pattern = f"%{q.strip()}%"
    return db.scalars(
        select(Product)
        .where(or_(Product.name.ilike(pattern), Product.brand.ilike(pattern), Product.ean.like(f"{q.strip()}%")))
        .order_by(Product.name)
        .limit(limit)
    ).all()


@router.post("", response_model=ProductOut, status_code=201)
def create_product(payload: ProductCreate, db: Session = Depends(get_db)):
    ean = clean_ean(payload.ean)
    if db.scalar(select(Product).where(Product.ean == ean)):
        raise api_error(409, "product_exists", "Ce produit existe déjà.")
    value, unit = parse_quantity(payload.quantity)
    product = Product(
        ean=ean, name=payload.name.strip(), brand=(payload.brand or "").strip() or None,
        quantity=payload.quantity, quantity_value=value, quantity_unit=unit, source="user",
        created_by=payload.user_id,
    )
    db.add(product)
    db.commit()
    db.refresh(product)
    return product


@router.get("/{ean}", response_model=ProductOut)
def get_product(ean: str, db: Session = Depends(get_db)):
    return resolve_product(db, ean)


@router.post("/{ean}/image", response_model=ProductOut)
async def add_product_image(ean: str, file: UploadFile = File(...), user_id: str = Form(..., pattern=USER_ID_PATTERN),
                            db: Session = Depends(get_db)):
    """Photo de l'emballage pour un produit qui n'en a pas (catalogue maison).

    Une photo existante n'est jamais remplacée : ça évite qu'un seul
    utilisateur puisse dégrader une fiche correcte.
    """
    product = require_product(db, ean)
    if product.image_url:
        raise api_error(409, "image_exists", "Ce produit a déjà une photo.")
    data = await read_image(file)
    product.image_url = store_public_photo(data, "products")
    product.image_added_by = user_id
    db.commit()
    db.refresh(product)
    return product


@router.get("/{ean}/comparison")
def comparison(
    ean: str,
    latitude: float = Query(48.8566, ge=-90, le=90),
    longitude: float = Query(2.3522, ge=-180, le=180),
    radius_km: float = Query(10, gt=0, le=50),
    user_id: str | None = Query(None, max_length=100),
    db: Session = Depends(get_db),
):
    """Prix actuels du produit dans les magasins autour du point, du moins cher au plus cher."""
    product = require_product(db, ean)

    import_status = osm.ensure_area_imported(db, latitude, longitude, radius_km)
    sync_product_prices(db, product)

    stores = geo.stores_within(db, latitude, longitude, radius_km)
    # Une seule monnaie par comparaison : celle de la zone (près d'une frontière, on ne compare
    # pas des euros et des francs suisses).
    currency = currencies.of_area(stores)
    rows = list(pricing.current_prices(db, [product], stores, user_id, currency=currency).values())
    rows.sort(key=lambda r: (r["price"], -r["confidence"]))

    best_price = rows[0]["price"] if rows else None
    for index, row in enumerate(rows):
        row["rank"] = index + 1
        row["savings_vs_best"] = round(row["price"] - best_price, 2)

    stats = pricing.price_stats(db, product, currency=currency)

    # Rien de proche et récent : on montre quand même ce qu'on sait, à titre indicatif,
    # plutôt que de répondre « aucun prix » alors que des relevés existent.
    # Un magasin par enseigne (le plus proche) : c'est une comparaison entre enseignes.
    fallback = None
    if not rows:
        far_stores = pricing.stores_with_prices(db, product, latitude, longitude, FALLBACK_RADIUS_KM,
                                                max_age_days=FALLBACK_MAX_AGE_DAYS)
        far_currency = currencies.of_area(far_stores) if far_stores else currency
        far_rows = pricing.current_prices(db, [product], far_stores, user_id, max_age_days=FALLBACK_MAX_AGE_DAYS,
                                          currency=far_currency)
        nearest_rows = pricing.nearest_per_chain(far_rows.values(), limit=5)
        fallback = {
            "radius_km": FALLBACK_RADIUS_KM,
            "max_age_days": FALLBACK_MAX_AGE_DAYS,
            "currency": far_currency,
            "results": nearest_rows,
            "price_stats": pricing.price_stats(db, product, days=FALLBACK_MAX_AGE_DAYS, currency=far_currency),
        }

    # Des prix autour, mais pas dans toutes les enseignes : pour chaque enseigne absente,
    # le prix récent de son magasin le plus proche, un peu plus loin. Sans ça, quelqu'un qui scanne
    # chez Intermarché ne voit jamais Carrefour tant que personne n'a relevé le prix tout près.
    other_chains = None
    if rows:
        here_ids = {r["store_id"] for r in rows}
        wide_stores = [(s, d) for s, d in pricing.stores_with_prices(
            db, product, latitude, longitude, OTHER_CHAINS_RADIUS_KM) if s.id not in here_ids]
        wide_rows = pricing.current_prices(db, [product], wide_stores, user_id, currency=currency)
        others = pricing.nearest_per_chain(wide_rows.values(), exclude={pricing.chain_key(r["chain"]) for r in rows})
        if others:
            others.sort(key=lambda r: (r["price"], r["distance_km"] or 0))
            for row in others:
                row["savings_vs_best"] = round(row["price"] - best_price, 2)
            other_chains = {
                "radius_km": OTHER_CHAINS_RADIUS_KM,
                "max_age_days": settings.price_max_age_days,
                "results": others,
            }

    nearest = min(rows, key=lambda r: r["distance_km"]) if rows else None
    sources: dict[str, int] = {}
    for r in rows:
        sources[r["source"]] = sources.get(r["source"], 0) + 1

    return {
        "product": ProductOut.model_validate(product),
        "currency": currency,
        "results": rows,
        "best_price": best_price,
        "store_count": len(rows),
        "potential_savings": round(rows[-1]["price"] - rows[0]["price"], 2) if len(rows) > 1 else 0,
        "nearest_store_id": nearest["store_id"] if nearest else None,
        "price_stats": stats,
        "deal": pricing.deal_for(best_price, stats),
        "sources": sources,
        "fallback": fallback,
        "other_chains": other_chains,
        # Mêmes produits sous d'autres marques (ligne de courses commune), avec leur meilleur prix autour
        "equivalents": equivalents.best_equivalent_prices(db, product, stores, currency),
        "area": {
            "radius_km": radius_km,
            "stores_in_area": len(stores),
            "osm_import": "failed" if import_status is None else ("imported" if import_status else "cached"),
        },
    }


@router.get("/{ean}/history")
def history(ean: str, days: int = Query(90, ge=7, le=365),
            currency: str | None = Query(None, pattern=r"^[A-Z]{3}$", description="Monnaie (celle de la comparaison)"),
            db: Session = Depends(get_db)):
    """Tous les relevés récents du produit dans une monnaie (pour un graphique d'évolution).
    Sans monnaie : celle de la plupart des relevés."""
    product = require_product(db, ean)
    since = datetime.now(timezone.utc) - timedelta(days=days)
    rows = db.execute(
        select(PriceObservation, Store)
        .join(Store, Store.id == PriceObservation.store_id)
        .where(PriceObservation.product_id == product.id, PriceObservation.observed_at >= since, pricing.visible(),
               pricing.shelf_price())
        .order_by(PriceObservation.observed_at)
    ).all()
    if currency is None:
        counts = Counter(obs.currency for obs, _ in rows)
        currency = counts.most_common(1)[0][0] if counts else currencies.DEFAULT_CURRENCY
    rows = [(obs, store) for obs, store in rows if obs.currency == currency]
    return {
        "product": ProductOut.model_validate(product),
        "currency": currency,
        "stats": pricing.price_stats(db, product, days, currency=currency),
        "points": [
            {
                "observed_at": obs.observed_at,
                "price": float(obs.price),
                "is_promotion": obs.is_promotion,
                "chain": store.chain,
                "store_name": store.name,
                "source": obs.source,
            }
            for obs, store in rows
        ],
    }
