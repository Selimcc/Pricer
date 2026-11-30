"""Limites de contribution, comptées dans la base.

Sur Vercel, deux requêtes d'une même personne peuvent tomber sur deux instances
différentes : une limite gardée en mémoire n'en verrait qu'une partie. On compte
donc ce qui est déjà enregistré pendant l'heure écoulée, ce qui marche partout.
"""
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ClientError, PriceObservation, Receipt

WINDOW = timedelta(hours=1)


def _since() -> datetime:
    return datetime.now(timezone.utc) - WINDOW


def observations_allowed(db: Session, user_id: str, limit: int) -> bool:
    # Compté à la réception : un relevé fait hors ligne garde son heure de relevé (observed_at)
    # mais compte dans l'heure où il arrive. Les anciens relevés n'ont pas de created_at.
    received = func.coalesce(PriceObservation.created_at, PriceObservation.observed_at)
    count = db.scalar(select(func.count()).select_from(PriceObservation).where(
        PriceObservation.user_id == user_id,
        PriceObservation.source == "community",
        received >= _since(),
    )) or 0
    return count < limit


def receipts_allowed(db: Session, user_id: str, limit: int) -> bool:
    count = db.scalar(select(func.count()).select_from(Receipt).where(
        Receipt.user_id == user_id, Receipt.created_at >= _since(),
    )) or 0
    return count < limit


def client_errors_allowed(db: Session, user_id: str, limit: int) -> bool:
    count = db.scalar(select(func.count()).select_from(ClientError).where(
        ClientError.user_id == user_id, ClientError.created_at >= _since(),
    )) or 0
    return count < limit
