"""Ménage de nuit : erreurs de l'app de plus de CLIENT_ERRORS_KEEP_DAYS jours."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import delete

from app.core.config import settings
from app.db import SessionLocal
from app.models import ClientError


def run() -> int:
    limit = datetime.now(timezone.utc) - timedelta(days=settings.client_errors_keep_days)
    with SessionLocal() as db:
        deleted = db.execute(delete(ClientError).where(ClientError.created_at < limit)).rowcount or 0
        db.commit()
    print(f"[cleanup] {deleted} erreur(s) de l'app supprimée(s)")
    return deleted
