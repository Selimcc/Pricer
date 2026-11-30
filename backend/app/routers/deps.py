import re

from fastapi import HTTPException, Path, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.core.i18n import tr
from app.models import Product
from app.schemas.schemas import USER_ID_PATTERN
from app.services import catalog, storage
from app.services.ean import normalize_ean

_USER_RE = re.compile(USER_ID_PATTERN)


def api_error(status: int, code: str, message: str, **params) -> HTTPException:
    """Erreurs avec un `code` stable (pour l'app) et un message lisible (pour l'humain), dans la
    langue de l'app : `message` est la phrase française, avec ses valeurs à part ({km}, {days}…)."""
    return HTTPException(status_code=status, detail={"code": code, "message": tr(message, **params)})


async def read_image(file: UploadFile) -> bytes:
    """Contenu d'une photo envoyée, après contrôle du type et de la taille."""
    if (file.content_type or "").lower() not in storage.ALLOWED_TYPES:
        raise api_error(415, "bad_image", "Format d'image non pris en charge (JPEG, PNG ou WebP).")
    limit = settings.upload_limit_bytes
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise api_error(413, "image_too_large", "Photo trop lourde (max {mb} Mo).", mb=limit // (1024 * 1024))
    return data


def store_public_photo(data: bytes, folder: str) -> str:
    """Enregistre une photo visible par tous et renvoie son adresse, ou une erreur lisible."""
    try:
        return storage.save_public_photo(data, folder)
    except storage.InvalidImage:
        raise api_error(415, "bad_image", "Ce fichier n'est pas une image lisible. Reprends la photo.")
    except storage.StorageUnavailable:
        raise api_error(503, "photos_disabled", "Les photos ne sont pas activées sur ce serveur.")
    except storage.StorageError:
        raise api_error(502, "storage_error", "La photo n'a pas pu être enregistrée. Réessaie dans un moment.")


def valid_user_id(user_id: str = Path(...)) -> str:
    if not _USER_RE.match(user_id):
        raise api_error(422, "invalid_user", "Identifiant utilisateur invalide.")
    return user_id


def clean_ean(raw: str) -> str:
    ean = normalize_ean(raw)
    if not ean:
        raise api_error(422, "invalid_ean", "Ce code-barres n'est pas valide. La lecture a probablement échoué : rescanne le produit.")
    return ean


def find_product(db: Session, raw_ean: str) -> Product | None:
    return db.scalar(select(Product).where(Product.ean == clean_ean(raw_ean)))


def resolve_product(db: Session, raw_ean: str) -> Product:
    """Produit en base, sinon les bases ouvertes (et on le garde chez nous), sinon 404."""
    ean = clean_ean(raw_ean)
    product = db.scalar(select(Product).where(Product.ean == ean))
    if product and product.source == "op_import":
        return complete_imported(db, product)
    if product:
        return product
    external = catalog.lookup_ean(ean)
    if not external:
        raise api_error(404, "product_not_found", "Produit inconnu de toutes nos sources. Tu peux l'ajouter toi-même.")
    product = Product(ean=ean, **external)
    db.add(product)
    db.commit()
    db.refresh(product)
    return product


def require_product(db: Session, raw_ean: str) -> Product:
    product = find_product(db, raw_ean)
    if not product:
        raise api_error(404, "product_not_found", "Produit inconnu. Scanne-le d'abord.")
    return product


def complete_imported(db: Session, product: Product) -> Product:
    """Fiche créée par l'import Open Prices (nom seul) : on la complète une fois depuis le catalogue."""
    external = catalog.lookup_ean(product.ean)
    if external:
        for key, value in external.items():
            if key == "name" and value == catalog.UNNAMED:
                continue  # le nom venu d'Open Prices vaut mieux que « Produit sans nom »
            if value is not None or key == "source":
                setattr(product, key, value)
    else:
        product.source = "open_prices"
    db.commit()
    db.refresh(product)
    return product
