"""Fiabilité d'un contributeur : ce que les autres ont confirmé de ses relevés.

Pas de comptes pour l'instant : un contributeur est l'identifiant anonyme de son téléphone.
Sa fiabilité ne vient pas du nombre de ses relevés mais de l'avis des autres sur eux :
- relevé confirmé : au moins une autre personne l'a confirmé, et il n'est pas contesté ;
- relevé contesté : rejeté par d'autres dans les 24 h qui suivent. Plus tard, le prix a pu
  changer ou le produit à date courte a pu partir : ce n'est pas la faute de l'auteur.
Les votes de l'auteur sur ses propres relevés (« mon bon plan est parti ») ne comptent pas.
"""
from collections import defaultdict
from collections.abc import Iterable
from datetime import timedelta

from sqlalchemy import and_, case, func, select
from sqlalchemy.orm import Session

from app.models import ObservationVote, PriceObservation
from app.services.pricing import is_disputed

EARLY_WINDOW = timedelta(hours=24)
TRUSTED_MIN_CONFIRMED = 3
TRUSTED_MIN_SHARE = 0.8
NEW_MAX_OBSERVATIONS = 3


def describe(confirmed: int, disputed: int, observations: int) -> dict:
    """Badge montré à côté d'un relevé ou dans le profil."""
    judged = confirmed + disputed
    if confirmed >= TRUSTED_MIN_CONFIRMED and confirmed / judged >= TRUSTED_MIN_SHARE:
        level, label = "trusted", "Contributeur fiable"
    elif disputed >= 2 and disputed > confirmed:
        level, label = "doubtful", "Plusieurs relevés contestés"
    elif observations < NEW_MAX_OBSERVATIONS and judged == 0:
        level, label = "new", "Nouveau contributeur"
    elif confirmed:
        level, label = "regular", f"{confirmed} relevé{'s' if confirmed > 1 else ''} confirmé{'s' if confirmed > 1 else ''}"
    else:
        level, label = "regular", "Pas encore de relevé confirmé"
    return {"level": level, "label": label, "confirmed": confirmed, "disputed": disputed, "observations": observations}


def reliability(db: Session, user_ids: Iterable[str]) -> dict[str, dict]:
    """Fiabilité de plusieurs contributeurs en deux requêtes -> {user_id: badge}."""
    ids = {u for u in user_ids if u}
    if not ids:
        return {}
    community = and_(PriceObservation.user_id.in_(ids), PriceObservation.source == "community")
    observations = dict(db.execute(
        select(PriceObservation.user_id, func.count()).where(community).group_by(PriceObservation.user_id)
    ).all())

    early = ObservationVote.created_at <= PriceObservation.observed_at + EARLY_WINDOW
    rows = db.execute(
        select(
            PriceObservation.user_id,
            func.sum(case((ObservationVote.vote == 1, 1), else_=0)),
            func.sum(case((and_(ObservationVote.vote == -1, early), 1), else_=0)),
        )
        .join(ObservationVote, ObservationVote.observation_id == PriceObservation.id)
        .where(community, ObservationVote.user_id != PriceObservation.user_id)
        .group_by(PriceObservation.user_id, PriceObservation.id)
    ).all()
    judged: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for user_id, confirmations, early_rejections in rows:
        c, r = int(confirmations or 0), int(early_rejections or 0)
        if is_disputed(c, r):
            judged[user_id][1] += 1
        elif c >= 1:
            judged[user_id][0] += 1
    return {u: describe(*judged[u], observations=int(observations.get(u, 0))) for u in ids}
