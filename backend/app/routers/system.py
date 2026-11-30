from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import HTMLResponse
from sqlalchemy import func, select, text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app import db as app_db
from app.core.config import settings
from app.db import get_db
from app.models import ObservationVote, OsmImportArea, PriceObservation, Product, ShoppingListItem, Store
from app.services import storage
from app.services.receipts import ocr

router = APIRouter(tags=["Système"])

API_VERSION = "0.10.0"
DASHBOARD_FILE = Path(__file__).resolve().parent.parent / "static" / "dashboard.html"


@router.get("/", include_in_schema=False)
def root():
    """Adresse de base de l'API (ouverte dans un navigateur) : ce que c'est et où aller."""
    return {"name": "Pricer API", "version": API_VERSION, "health": "/health", "docs": "/docs"}


@router.get("/health")
def health(db: Session = Depends(get_db)):
    """État du serveur : base joignable, schéma à jour, photos et lecture des tickets disponibles."""
    from app.migrate import head_revision

    info = {
        "status": "ok",
        "version": API_VERSION,
        "hosting": "vercel" if settings.vercel else "server",
        "photos": settings.resolved_storage,
        "receipts": ocr.resolved_engine() or "off",
    }
    if app_db.DATABASE_PROBLEM:
        return {**info, "status": "degraded", "database": "invalid_url"}
    try:
        db.execute(text("SELECT 1"))
        info["database"] = "ok"
    except SQLAlchemyError:
        db.rollback()
        return {**info, "status": "degraded", "database": "error"}
    try:
        info["postgis"] = db.scalar(text("SELECT postgis_lib_version()"))
        current = db.scalar(text("SELECT version_num FROM alembic_version"))
        info["schema"] = "ok" if current == head_revision() else "migration_needed"
    except SQLAlchemyError:
        db.rollback()
        info["schema"] = "migration_needed"
    if info["schema"] != "ok":
        info["status"] = "degraded"
    return info


@router.post("/health/photos")
def photos_check():
    """Écrit puis efface une petite image : vérifie le stockage des photos (Vercel Blob…) sans
    toucher aux données. Derrière la clé d'accès, comme toute écriture."""
    try:
        storage.self_test()
    except storage.StorageError as exc:
        return {"photos": "error", "backend": settings.resolved_storage, "detail": str(exc)}
    return {"photos": "ok", "backend": settings.resolved_storage}


@router.get("/ping")
def ping():
    """Comme /health, mais derrière la clé d'accès : l'app s'en sert pour vérifier la clé saisie."""
    return {"pong": True, "version": API_VERSION}


@router.get("/stats")
def stats(db: Session = Depends(get_db)):
    def count(model, *where):
        return db.scalar(select(func.count()).select_from(model).where(*where)) or 0

    by_source = dict(db.execute(
        select(PriceObservation.source, func.count()).group_by(PriceObservation.source)).all())
    stores_by_source = dict(db.execute(select(Store.source, func.count()).group_by(Store.source)).all())
    return {
        "products": count(Product),
        "stores": count(Store),
        "observations": count(PriceObservation),
        "votes": count(ObservationVote),
        "contributors": db.scalar(select(func.count(func.distinct(PriceObservation.user_id))).where(
            PriceObservation.source == "community")) or 0,
        "list_items": count(ShoppingListItem),
        "osm_areas": count(OsmImportArea),
        "observations_by_source": by_source,
        "stores_by_source": stores_by_source,
        "flagged": count(PriceObservation, PriceObservation.flagged.is_(True)),
        "with_proof": count(PriceObservation, PriceObservation.proof_image_url.is_not(None)),
    }


@router.get("/dashboard", response_class=HTMLResponse, include_in_schema=False)
def dashboard():
    return DASHBOARD_FILE.read_text(encoding="utf-8")
