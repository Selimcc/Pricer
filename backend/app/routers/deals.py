"""Anti-gaspi : produits à date courte vendus moins cher, relevés par la communauté.

Un bon plan, c'est un relevé de type « Date courte » (promotion_type = clearance). Il est
éphémère : quelques articles, pour quelques heures. D'où des règles à part :
- il reste visible `deals_max_age_hours` après son relevé ou la dernière confirmation
  « toujours là » ;
- il disparaît dès que l'avis le plus récent dit « plus là » (vote -1, auteur compris) ;
- on montre ce qui permet d'y croire : photo de l'étiquette, relevé fait sur place,
  confirmations, fiabilité de la personne qui l'a posté.
"""
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import get_db
from app.models import ObservationVote, PriceObservation, Product, Store
from app.routers.deps import api_error
from app.schemas.schemas import USER_ID_PATTERN
from app.services import geo, pricing, reputation

router = APIRouter(prefix="/deals", tags=["Anti-gaspi"])

# Un relevé plus ancien ne peut plus être affiché, même confirmé depuis : borne la recherche.
LOOKBACK = timedelta(days=7)


def discount_percent(price: float, regular: float | None) -> int | None:
    if regular is None or regular <= price:
        return None
    return round((1 - price / regular) * 100)


@router.get("/nearby")
def nearby_deals(
    latitude: float = Query(..., ge=-90, le=90),
    longitude: float = Query(..., ge=-180, le=180),
    radius_km: float = Query(5, gt=0, le=30),
    store_id: int | None = Query(None, description="Seulement ce magasin (sa fiche)"),
    ean: str | None = Query(None, pattern=r"^\d{8,14}$", description="Seulement ce produit (sa fiche)"),
    user_id: str | None = Query(None, pattern=USER_ID_PATTERN),
    limit: int = Query(40, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Produits à date courte encore là, autour d'un point (ou dans un magasin), du plus récent au plus ancien."""
    now = datetime.now(timezone.utc)
    window = timedelta(hours=settings.deals_max_age_hours)

    if store_id is not None:
        store = db.get(Store, store_id)
        if not store:
            raise api_error(404, "store_not_found", "Magasin introuvable.")
        stores = [(store, geo.distance_km(db, store, latitude, longitude))]
    else:
        stores = geo.stores_within(db, latitude, longitude, radius_km, limit=2000)
    store_by_id = {s.id: (s, d) for s, d in stores}
    if not store_by_id:
        return []

    rows = db.execute(
        select(PriceObservation, Product)
        .join(Product, Product.id == PriceObservation.product_id)
        .where(
            PriceObservation.store_id.in_(store_by_id),
            PriceObservation.promotion_type == pricing.CLEARANCE,
            PriceObservation.observed_at >= now - LOOKBACK,
            pricing.visible(),
            *([Product.ean == ean] if ean else []),
        )
        .order_by(PriceObservation.observed_at.desc(), PriceObservation.id.desc())
        .limit(500)
    ).all()
    if not rows:
        return []

    votes: dict[int, list] = {}
    for observation_id, voter, vote, voted_at in db.execute(
        select(ObservationVote.observation_id, ObservationVote.user_id, ObservationVote.vote, ObservationVote.created_at)
        .where(ObservationVote.observation_id.in_([obs.id for obs, _ in rows]))
    ).all():
        votes.setdefault(observation_id, []).append((voter, vote, voted_at))

    deals, seen = [], set()
    for obs, product in rows:
        cast = votes.get(obs.id, [])
        confirmed_at = max([obs.observed_at] + [at for _, v, at in cast if v == 1])
        gone_at = max([at for _, v, at in cast if v == -1], default=None)
        if confirmed_at < now - window or (gone_at is not None and gone_at >= confirmed_at):
            continue
        # Deux personnes ont relevé le même produit au même endroit : on garde le plus récent.
        key = (obs.product_id, obs.store_id)
        if key in seen:
            continue
        seen.add(key)
        deals.append((obs, product, cast, confirmed_at))

    deals.sort(key=lambda d: d[3], reverse=True)
    deals = deals[:limit]
    badges = reputation.reliability(db, [obs.user_id for obs, *_ in deals if obs.source == "community"])

    result = []
    for obs, product, cast, confirmed_at in deals:
        store, distance = store_by_id[obs.store_id]
        price = float(obs.price)
        regular = float(obs.regular_price) if obs.regular_price is not None else None
        result.append({
            "id": obs.id,
            "ean": product.ean,
            "product": product.name,
            "brand": product.brand,
            "quantity": product.quantity,
            "image_url": product.image_url,
            "store_id": store.id,
            "chain": store.chain,
            "store_name": store.name,
            "store_city": store.city,
            "store_latitude": store.latitude,
            "store_longitude": store.longitude,
            "distance_km": distance,
            "price": price,
            "currency": obs.currency,
            "regular_price": regular,
            "discount_percent": discount_percent(price, regular),
            "observed_at": obs.observed_at,
            "last_confirmed_at": confirmed_at,
            "expires_at": confirmed_at + window,
            "confirmations": sum(1 for voter, v, _ in cast if v == 1),
            "my_vote": next((v for voter, v, _ in cast if user_id and voter == user_id), None),
            "is_mine": bool(user_id) and obs.user_id == user_id,
            "has_proof": bool(obs.proof_image_url),
            "proof_image_url": pricing.public_proof_url(obs.proof_image_url),
            "gps_verified": obs.gps_verified,
            "source": obs.source,
            "source_label": pricing.source_label(obs),
            "contributor": badges.get(obs.user_id) if obs.source == "community" else None,
        })
    return result
