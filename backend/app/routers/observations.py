from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.i18n import number, tr
from app.db import get_db
from app.models import ObservationVote, PriceObservation, Product, Store
from app.routers.deps import api_error, read_image, require_product, store_public_photo
from app.schemas import ObservationCreate, VoteCreate
from app.services import currencies, geo, pricing, ratelimit
from app.services.providers.open_prices import PROMOTION_LABELS
from app.services.scoring import confidence_for, haversine_km

router = APIRouter(prefix="/observations", tags=["Relevés de prix"])

DUPLICATE_WINDOW = timedelta(hours=6)


@router.get("/recent")
def recent_observations(
    limit: int = Query(12, ge=1, le=100),
    latitude: float | None = Query(None, ge=-90, le=90),
    longitude: float | None = Query(None, ge=-180, le=180),
    radius_km: float = Query(10, gt=0, le=50),
    db: Session = Depends(get_db),
):
    """Derniers prix relevés ; avec une position, seulement dans les magasins autour (avec la distance)."""
    query = (
        select(PriceObservation, Product, Store)
        .join(Product, Product.id == PriceObservation.product_id)
        .join(Store, Store.id == PriceObservation.store_id)
        # Le fil montre l'activité des gens et des bases ouvertes, pas les prix lus sur les sites ;
        # les produits à date courte ont leur propre rubrique (anti-gaspi).
        .where(PriceObservation.source.not_in(("online",)), pricing.shelf_price())
    )
    distances: dict[int, float] = {}
    if latitude is not None and longitude is not None:
        since = datetime.now(timezone.utc) - timedelta(days=settings.price_max_age_days)
        distances = {s.id: d for s, d in geo.stores_within(db, latitude, longitude, radius_km, limit=2000)}
        if not distances:
            return []
        query = query.where(PriceObservation.store_id.in_(distances), PriceObservation.observed_at >= since)
    rows = db.execute(
        query.order_by(PriceObservation.observed_at.desc(), PriceObservation.id.desc()).limit(limit)
    ).all()
    votes = pricing.vote_counts(db, [obs.id for obs, _, _ in rows])
    result = []
    for obs, product, store in rows:
        c, r = votes.get(obs.id, (0, 0))
        conf = confidence_for(obs.observed_at, c, r, has_proof=bool(obs.proof_image_url),
                              gps_verified=obs.gps_verified, flagged=obs.flagged)
        result.append({
            "id": obs.id,
            "ean": product.ean,
            "product": product.name,
            "brand": product.brand,
            "image_url": product.image_url,
            "store": store.name,
            "chain": store.chain,
            "city": store.city,
            "price": float(obs.price),
            "currency": obs.currency,
            "promotion": obs.promotion_label if obs.is_promotion else None,
            "promotion_type": obs.promotion_type if obs.is_promotion else None,
            "observed_at": obs.observed_at,
            "source": obs.source,
            "distance_km": distances.get(store.id),
            "gps_verified": obs.gps_verified,
            "has_proof": bool(obs.proof_image_url),
            "flagged": obs.flagged,
            "confirmations": c,
            "rejections": r,
            **conf,
        })
    return result


def observed_time(value: datetime | None) -> datetime:
    """Heure du relevé : maintenant, ou celle envoyée par l'app pour un relevé fait hors ligne."""
    now = datetime.now(timezone.utc)
    if value is None:
        return now
    if value.tzinfo is None:
        value = value.replace(tzinfo=timezone.utc)
    if value > now + timedelta(minutes=5):
        raise api_error(400, "invalid_date", "L'heure du relevé est dans le futur : vérifie l'heure du téléphone.")
    if value < now - timedelta(hours=settings.offline_max_age_hours):
        raise api_error(
            400, "too_old",
            "Relevé fait il y a plus de {days} jours : il n'est pas publié, le prix a pu changer depuis.",
            days=settings.offline_max_age_hours // 24,
        )
    return min(value, now)


@router.post("")
def create_observation(payload: ObservationCreate, db: Session = Depends(get_db)):
    product = require_product(db, payload.ean)
    store = db.get(Store, payload.store_id)
    if not store:
        raise api_error(404, "store_not_found", "Magasin introuvable.")

    # Envoi rejoué (réponse perdue, relevé hors ligne renvoyé) : on renvoie le relevé déjà reçu.
    external_id = f"app:{payload.client_ref}" if payload.client_ref else None
    if external_id:
        known = db.scalar(select(PriceObservation).where(
            PriceObservation.source == "community", PriceObservation.external_id == external_id))
        if known:
            return {"id": known.id, "status": "duplicate", "gps_verified": known.gps_verified,
                    "gps_distance_m": known.gps_distance_m, "flagged": known.flagged,
                    "message": tr("Ce relevé était déjà enregistré.")}
    observed_at = observed_time(payload.observed_at)

    if not ratelimit.observations_allowed(db, payload.user_id, settings.max_contributions_per_hour):
        raise api_error(429, "rate_limited", "Beaucoup de relevés en peu de temps. Réessaie un peu plus tard.")

    # Présence en magasin : on refuse seulement si c'est clairement impossible,
    # sinon le relevé est accepté et le GPS vérifié augmente sa confiance.
    distance_m, gps_verified = None, False
    if payload.latitude is not None and payload.longitude is not None:
        distance_km = haversine_km(payload.latitude, payload.longitude, store.latitude, store.longitude)
        distance_m = round(distance_km * 1000)
        if distance_km > settings.gps_max_distance_km:
            raise api_error(
                400, "too_far", "Tu es à {km} km de ce magasin. Un relevé doit être fait sur place.",
                km=number(distance_km, 1),
            )
        gps_verified = distance_m <= settings.gps_verified_radius_m

    promo_type = payload.promotion_type if payload.is_promotion else None
    if payload.is_promotion and not promo_type:
        promo_type = "sale"
    if payload.is_promotion and payload.regular_price is not None and payload.regular_price <= payload.price:
        raise api_error(400, "regular_price_too_low",
                        "Le prix sans la promo doit être plus élevé que le prix affiché.")

    # Monnaie du pays du magasin : un relevé à Genève est en francs suisses.
    currency = currencies.for_store(store)

    # Prix anormal par rapport à ce qu'on connaît : accepté mais signalé. Un produit à date courte
    # peut légitimement coûter 70 % de moins.
    flagged = False
    med, count = pricing.recent_median(db, product.id, currency)
    low = 0.1 if promo_type == pricing.CLEARANCE else 0.4
    if med and count >= 3 and not (low * med <= float(payload.price) <= 2.5 * med):
        flagged = True
    label = (payload.promotion_label or PROMOTION_LABELS.get(promo_type or "", "")) if payload.is_promotion else None

    values = dict(
        price=payload.price, currency=currency, is_promotion=payload.is_promotion, promotion_type=promo_type,
        promotion_label=label or None,
        regular_price=payload.regular_price if payload.is_promotion else None,
        latitude=payload.latitude, longitude=payload.longitude,
        gps_distance_m=distance_m, gps_verified=gps_verified, flagged=flagged,
        observed_at=observed_at,
    )

    # Même personne, même produit, même magasin, il y a peu : on corrige au lieu de dupliquer.
    recent = db.scalar(
        select(PriceObservation).where(
            PriceObservation.user_id == payload.user_id,
            PriceObservation.product_id == product.id,
            PriceObservation.store_id == store.id,
            PriceObservation.source == "community",
            PriceObservation.observed_at >= datetime.now(timezone.utc) - DUPLICATE_WINDOW,
        ).order_by(PriceObservation.observed_at.desc())
    )
    if recent:
        for k, v in values.items():
            setattr(recent, k, v)
        obs, status = recent, "updated"
    else:
        obs = PriceObservation(product_id=product.id, store_id=store.id, user_id=payload.user_id,
                               source="community", proof_image_url=payload.proof_image_url,
                               external_id=external_id, **values)
        db.add(obs)
        status = "created"
    db.commit()
    db.refresh(obs)

    message = tr("Merci ! Ton prix est en ligne.")
    if flagged:
        message = tr("Prix enregistré, mais il est très différent des autres relevés : il sera vérifié par la communauté.")
    elif promo_type == pricing.CLEARANCE:
        message = (tr("Merci ! Ton bon plan anti-gaspi est visible autour de toi pendant {hours} h.",
                      hours=settings.deals_max_age_hours)
                   if gps_verified else tr("Bon plan publié. Une photo de l'étiquette aide les autres à y croire."))
    elif not gps_verified:
        message = tr("Prix enregistré. Ajoute une photo de l'étiquette pour qu'il soit plus fiable.")
    return {"id": obs.id, "status": status, "currency": currency, "gps_verified": gps_verified,
            "gps_distance_m": distance_m, "flagged": flagged, "message": message}


@router.post("/{observation_id}/proof")
async def upload_proof(observation_id: int, file: UploadFile = File(...), user_id: str = Form(...),
                       db: Session = Depends(get_db)):
    """Photo de l'étiquette ou du ticket, rattachée à un relevé existant."""
    obs = db.get(PriceObservation, observation_id)
    if not obs:
        raise api_error(404, "observation_not_found", "Relevé introuvable.")
    if obs.user_id != user_id:
        raise api_error(403, "not_owner", "Seul l'auteur du relevé peut ajouter sa preuve.")
    data = await read_image(file)
    obs.proof_image_url = store_public_photo(data, "proofs")
    db.commit()
    return {"id": obs.id, "proof_image_url": obs.proof_image_url}


@router.post("/{observation_id}/vote")
def vote_observation(observation_id: int, payload: VoteCreate, db: Session = Depends(get_db)):
    obs = db.get(PriceObservation, observation_id)
    if not obs:
        raise api_error(404, "observation_not_found", "Relevé introuvable.")
    # On ne vote pas pour son propre relevé, sauf pour dire que son bon plan anti-gaspi est parti.
    closing_own_deal = obs.promotion_type == pricing.CLEARANCE and payload.vote == -1
    if obs.user_id == payload.user_id and not closing_own_deal:
        raise api_error(400, "own_observation", "Tu ne peux pas voter pour ton propre relevé.")
    existing = db.scalar(select(ObservationVote).where(
        ObservationVote.observation_id == observation_id,
        ObservationVote.user_id == payload.user_id,
    ))
    if existing:
        existing.vote = payload.vote
        existing.created_at = datetime.now(timezone.utc)
    else:
        db.add(ObservationVote(observation_id=observation_id, user_id=payload.user_id, vote=payload.vote))
    db.commit()
    c, r = pricing.vote_counts(db, [observation_id]).get(observation_id, (0, 0))
    conf = confidence_for(obs.observed_at, c, r, has_proof=bool(obs.proof_image_url),
                          gps_verified=obs.gps_verified, flagged=obs.flagged)
    return {"status": "ok", "confirmations": c, "rejections": r, "my_vote": payload.vote,
            "disputed": pricing.is_disputed(c, r), **conf}
