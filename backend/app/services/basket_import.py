"""Import des prix relevés par la tâche « panier de la semaine ».

Chaque semaine, la tâche compare les produits de Selim sur les sites des enseignes (intermarche.com,
carrefour.fr, auchan.fr, picard.fr…) pour remplir son panier, puis envoie ce qu'elle a relevé :

    {
      "date": "2026-12-03",
      "zone": {"latitude": 48.947, "longitude": 2.145, "radius_km": 10},
      "stores": {"intermarche": {"city": "Maisons-Laffitte"}},
      "lines": [
        {"line": "Thon, 3 × 140 g", "offers": [
          {"retailer": "intermarche", "ean": "3250391234567", "name": "Thon entier au naturel",
           "brand": "Pâturages", "quantity": "3 x 140 g", "price": 6.27, "regular_price": null,
           "url": "https://www.intermarche.com/produit/..."}
        ]}
      ]
    }

- `price` : prix d'un article tel que vendu (un paquet), pas le total de la semaine ;
  `regular_price` : prix barré s'il y a une promotion.
- Chaque offre devient un prix « online » (« Prix carrefour.fr ») dans le magasin de l'enseigne le plus
  proche du centre de `zone`, ou le plus proche dans la ville `stores.<enseigne>.city`. Pour une enseigne
  aux prix nationaux (Picard), dans tous ses magasins de la zone.
- Les offres d'une même ligne deviennent des produits équivalents (groupe « line »).
- Renvoyer le même panier le même jour ne crée pas de doublon.
"""
from datetime import datetime, time, timezone
from decimal import Decimal, InvalidOperation

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.i18n import tr
from app.models import OnlineOffer, PriceObservation, Product, ProductGroup, ProductGroupMember
from app.services import geo
from app.services.ean import normalize_ean
from app.services.online_prices import RETAILERS, user_id_for
from app.services.quantity import parse_quantity

MAX_LINES = 80
MAX_RADIUS_KM = 30
BASKET_SOURCE = "basket"  # fiche créée par l'import : complétée par l'enrichissement de nuit


class BasketImportError(ValueError):
    pass


def _price(value) -> Decimal | None:
    try:
        price = Decimal(str(value).replace(",", ".")).quantize(Decimal("0.01"))
    except (InvalidOperation, ValueError, TypeError):
        return None
    return price if Decimal("0.01") <= price <= Decimal("1000") else None


def _products(db: Session, offers: list[dict]) -> tuple[dict[str, Product], int]:
    """Produit de chaque code-barres, créé avec ce que la tâche a lu sur le site s'il est inconnu."""
    eans = {o["ean"] for o in offers}
    found = {p.ean: p for p in db.scalars(select(Product).where(Product.ean.in_(eans)))}
    created = 0
    for offer in offers:
        if offer["ean"] in found:
            continue
        value, unit = parse_quantity(offer.get("quantity"))
        product = Product(
            ean=offer["ean"],
            name=(str(offer.get("name") or "").strip() or f"Produit {offer['ean']}")[:255],
            brand=(str(offer.get("brand") or "").strip() or None),
            quantity=(str(offer.get("quantity") or "").strip()[:100] or None),
            quantity_value=value, quantity_unit=unit, source=BASKET_SOURCE,
        )
        db.add(product)
        found[product.ean] = product
        created += 1
    db.flush()
    return found, created


def _group(db: Session, name: str) -> ProductGroup:
    group = db.scalar(select(ProductGroup).where(ProductGroup.name == name))
    if not group:
        group = ProductGroup(name=name)
        db.add(group)
        db.flush()
    return group


def import_basket(db: Session, payload: dict) -> dict:
    lines = payload.get("lines")
    zone = payload.get("zone") or {}
    if not isinstance(lines, list) or not lines:
        raise BasketImportError(tr("Aucune ligne (« lines ») dans l'envoi."))
    if len(lines) > MAX_LINES:
        raise BasketImportError(tr("Trop de lignes : {n} pour {max} au maximum.", n=len(lines), max=MAX_LINES))
    try:
        lat, lon = float(zone["latitude"]), float(zone["longitude"])
    except (KeyError, TypeError, ValueError):
        raise BasketImportError(tr("« zone » doit contenir latitude et longitude.")) from None
    radius = min(float(zone.get("radius_km") or 10), MAX_RADIUS_KM)
    try:
        day = datetime.fromisoformat(str(payload.get("date"))).date()
    except ValueError:
        day = datetime.now(timezone.utc).date()
    checked_at = datetime.combine(day, time(12, 0), tzinfo=timezone.utc)
    store_hints = payload.get("stores") or {}

    stats = {"lines": 0, "offers": 0, "new_products": 0, "prices_in_stores": 0, "skipped": []}
    kept: list[tuple[str, dict]] = []  # (ligne, offre valide)
    for line in lines:
        if not isinstance(line, dict):
            continue
        name = " ".join(str(line.get("line") or "").split())[:160]
        offers = line.get("offers") if isinstance(line.get("offers"), list) else []
        if not name or not offers:
            continue
        stats["lines"] += 1
        for offer in offers:
            if not isinstance(offer, dict):
                continue
            retailer = str(offer.get("retailer") or "").lower()
            price = _price(offer.get("price"))
            ean = normalize_ean(str(offer.get("ean") or ""))
            if retailer not in RETAILERS or price is None:
                stats["skipped"].append(f"{name} · {retailer or '?'} : " + tr("enseigne ou prix invalide"))
            elif not ean:
                stats["skipped"].append(f"{name} · {retailer} : " + tr("code-barres absent ou invalide"))
            else:
                kept.append((name, {**offer, "retailer": retailer, "ean": ean, "price": price,
                                    "regular_price": _price(offer.get("regular_price"))}))

    products, stats["new_products"] = _products(db, [offer for _, offer in kept])
    offer_rows, members, touched, groups = {}, set(), {}, {}
    for name, offer in kept:
        product = products[offer["ean"]]
        if name not in groups:
            groups[name] = _group(db, name).id
        promo = offer["regular_price"] is not None and offer["regular_price"] > offer["price"]
        offer_rows[(offer["retailer"], product.id)] = {
            "retailer": offer["retailer"], "product_id": product.id, "found": True, "price": offer["price"],
            "regular_price": offer["regular_price"] if promo else None, "is_promotion": promo,
            "url": (str(offer.get("url") or "")[:2000] or None), "error": None, "checked_at": checked_at,
        }
        members.add((groups[name], product.id))
        touched.setdefault(offer["retailer"], {})[product.id] = (product, offer_rows[(offer["retailer"], product.id)])
    if offer_rows:
        stmt = insert(OnlineOffer).values(list(offer_rows.values()))
        db.execute(stmt.on_conflict_do_update(
            constraint="uq_online_offer",
            set_={k: stmt.excluded[k] for k in ("found", "price", "regular_price", "is_promotion", "url", "error",
                                                "checked_at")}))
        db.execute(insert(ProductGroupMember).values([{"group_id": g, "product_id": p} for g, p in members])
                   .on_conflict_do_nothing(constraint="uq_group_member"))
    stats["offers"] = len(offer_rows)

    # Chaque prix va dans le magasin de son enseigne le plus proche (tous ses magasins si prix nationaux) :
    # le prix d'un site ne dit rien des autres magasins de l'enseigne, qui ont souvent les leurs.
    stores = geo.stores_within(db, lat, lon, radius, limit=3000)  # du plus proche au plus loin
    rows = []
    for key, items in touched.items():
        retailer = RETAILERS[key]
        chain_stores = [s for s, _ in stores if retailer.applies_to(s.chain)]
        city = str((store_hints.get(key) or {}).get("city") or "").strip().lower()
        if city:
            chain_stores = [s for s in chain_stores if (s.city or "").strip().lower() == city] or chain_stores
        if not retailer.national:
            chain_stores = chain_stores[:1]
        if not chain_stores:
            stats["skipped"].append(f"{retailer.site} : " + tr("aucun magasin de l'enseigne à moins de {km} km",
                                                               km=f"{radius:g}"))
            continue
        for product, offer in items.values():
            for store in chain_stores:
                rows.append({
                    "product_id": product.id, "store_id": store.id, "user_id": user_id_for(retailer),
                    "price": offer["price"], "currency": "EUR", "regular_price": offer["regular_price"],
                    "is_promotion": offer["is_promotion"], "promotion_type": "sale" if offer["is_promotion"] else None,
                    "promotion_label": "Promotion" if offer["is_promotion"] else None,
                    "source": "online", "gps_verified": False, "flagged": False, "observed_at": checked_at,
                    "external_id": f"{key}:{product.ean}:{store.id}:{checked_at:%Y%m%d}",
                })
    if rows:
        result = db.execute(insert(PriceObservation).values(rows)
                            .on_conflict_do_nothing(constraint="uq_observations_source_external")
                            .returning(PriceObservation.id))
        stats["prices_in_stores"] = len(result.all())
    db.commit()
    return stats
