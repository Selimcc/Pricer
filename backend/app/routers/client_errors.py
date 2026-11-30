"""Erreurs remontées par l'app (navigateur ou téléphone).

L'app envoie ses plantages ici plutôt qu'à un service tiers : pas de compte de plus,
pas de donnée qui part ailleurs. On les lit dans le tableau de bord (/dashboard).
"""
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import get_db
from app.models import ClientError
from app.schemas import ClientErrorIn
from app.services import ratelimit

router = APIRouter(prefix="/client-errors", tags=["Système"])


def _cut(value: str | None, size: int) -> str | None:
    value = (value or "").strip()
    return value[:size] if value else None


@router.post("", status_code=202)
def report_error(payload: ClientErrorIn, request: Request, db: Session = Depends(get_db)):
    """Enregistre une erreur de l'app. Au-delà de la limite par heure, l'erreur est ignorée
    sans erreur en retour : l'app ne doit jamais planter parce qu'un rapport a échoué."""
    if not ratelimit.client_errors_allowed(db, payload.user_id, settings.max_client_errors_per_hour):
        return {"stored": False}
    error = ClientError(
        user_id=payload.user_id,
        platform=payload.platform,
        app_version=_cut(payload.app_version, 40),
        route=_cut(payload.route, 200),
        message=_cut(payload.message, 500) or "?",
        stack=_cut(payload.stack, 4000),
        user_agent=_cut(request.headers.get("user-agent"), 300),
    )
    db.add(error)
    db.commit()
    print(f"[client-error] {error.platform} {error.route or '-'} : {error.message}")
    return {"stored": True}


@router.get("")
def recent_errors(limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db)):
    """Dernières erreurs, les plus récentes d'abord."""
    rows = db.scalars(select(ClientError).order_by(ClientError.created_at.desc(), ClientError.id.desc())
                      .limit(limit)).all()
    return [
        {"id": e.id, "created_at": e.created_at, "platform": e.platform, "app_version": e.app_version,
         "route": e.route, "message": e.message, "stack": e.stack, "user_agent": e.user_agent,
         "user_id": e.user_id}
        for e in rows
    ]
