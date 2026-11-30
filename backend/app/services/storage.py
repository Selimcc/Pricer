"""Photos : preuves de prix et photos de produits (publiques), tickets de caisse (privés).

Où sont rangées les photos publiques (STORAGE_BACKEND, « auto » par défaut) :
- « local » : un dossier servi par l'API sous /uploads (Docker, serveur maison) ;
- « vercel_blob » : Vercel Blob, quand l'API tourne sur Vercel (disque en lecture seule) ;
- « none » : pas de photos (l'API répond 503 sur les envois).

Chaque photo est réencodée en JPEG de 1600 px au plus avant d'être gardée : plus
légère à servir, et débarrassée des métadonnées EXIF, dont la position GPS du
téléphone, qui n'ont rien à faire sur une photo visible par tous.
"""
import io
import uuid
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import settings

# Types acceptés à l'envoi ; tout est réenregistré en JPEG
ALLOWED_TYPES = ("image/jpeg", "image/png", "image/webp")
MAX_SIDE_PX = 1600
JPEG_QUALITY = 82
# Un an : chaque fichier a un nom unique et ne change jamais
CACHE_SECONDS = 365 * 24 * 3600


class StorageError(RuntimeError):
    """La photo n'a pas pu être enregistrée (service de stockage en panne…)."""


class StorageUnavailable(StorageError):
    """Aucun stockage configuré sur ce serveur."""


class InvalidImage(ValueError):
    """Le fichier envoyé n'est pas une image lisible."""


def normalize_image(data: bytes, max_side: int = MAX_SIDE_PX, quality: int = JPEG_QUALITY) -> bytes:
    """Image quelconque -> JPEG redressé, redimensionné, sans métadonnées."""
    from PIL import Image, ImageOps, UnidentifiedImageError

    try:
        img = Image.open(io.BytesIO(data))
        img = ImageOps.exif_transpose(img)  # photo de téléphone : remettre à l'endroit
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        img.thumbnail((max_side, max_side))
        out = io.BytesIO()
        img.save(out, format="JPEG", quality=quality, optimize=True)  # sans exif= : métadonnées retirées
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as exc:
        raise InvalidImage("Image illisible") from exc
    return out.getvalue()


def object_name(folder: str) -> str:
    now = datetime.now(timezone.utc)
    return f"{folder}/{now:%Y}/{now:%m}/{uuid.uuid4().hex}.jpg"


class LocalStorage:
    """Dossier sur le disque, servi par l'API sous /uploads."""

    name = "local"

    def __init__(self, root: str, url_prefix: str | None = "/uploads"):
        self.root = Path(root)
        self.url_prefix = url_prefix

    def save(self, data: bytes, folder: str) -> str:
        relative = object_name(folder)
        target = self.root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return f"{self.url_prefix}/{relative}" if self.url_prefix else relative

    def delete(self, url: str) -> None:
        relative = url.removeprefix(f"{self.url_prefix}/") if self.url_prefix else url
        (self.root / relative).unlink(missing_ok=True)


class VercelBlobStorage:
    """Store Vercel Blob public, relié au projet Vercel (variables posées par Vercel)."""

    name = "vercel_blob"

    def save(self, data: bytes, folder: str) -> str:
        try:
            from vercel.blob import sync as blob
        except ImportError as exc:  # paquet absent : requirements.txt pas à jour
            raise StorageUnavailable("Le module vercel-blob n'est pas installé.") from exc
        try:
            result = blob.put_blob(object_name(folder), data, access="public", content_type="image/jpeg",
                                   cache_control_max_age=CACHE_SECONDS)
        except blob.BlobError as exc:
            print(f"[storage] Vercel Blob : {type(exc).__name__} {exc}")
            raise StorageError(f"Vercel Blob a refusé la photo ({type(exc).__name__}).") from exc
        return result.url

    def delete(self, url: str) -> None:
        from vercel.blob import sync as blob

        try:
            blob.delete_blob(url)
        except blob.BlobError as exc:
            raise StorageError(f"Vercel Blob n'a pas effacé la photo ({type(exc).__name__}).") from exc


class DisabledStorage:
    name = "none"

    def save(self, data: bytes, folder: str) -> str:
        raise StorageUnavailable("Aucun stockage de photos n'est configuré sur ce serveur.")

    def delete(self, url: str) -> None:
        pass


def public_storage() -> LocalStorage | VercelBlobStorage | DisabledStorage:
    backend = settings.resolved_storage
    if backend == "vercel_blob":
        return VercelBlobStorage()
    if backend == "local":
        return LocalStorage(settings.upload_dir)
    return DisabledStorage()


def save_public_photo(data: bytes, folder: str) -> str:
    """Photo visible par tous (étiquette, emballage) -> URL à enregistrer en base."""
    return public_storage().save(normalize_image(data), folder)


def self_test() -> None:
    """Écrit puis efface une image minuscule : lève StorageError si le stockage ne marche pas."""
    from PIL import Image

    buf = io.BytesIO()
    Image.new("RGB", (8, 8), "white").save(buf, format="JPEG")
    store = public_storage()
    url = store.save(buf.getvalue(), "healthcheck")
    store.delete(url)


def save_receipt_photo(data: bytes) -> str | None:
    """Ticket de caisse : gardé en privé sur le serveur maison uniquement (jamais servi).

    En ligne, la photo n'est pas conservée : seuls le texte lu et les prix validés le sont.
    """
    if not settings.keeps_receipt_images:
        return None
    try:
        return LocalStorage(settings.receipts_dir, url_prefix=None).save(
            normalize_image(data, max_side=2400, quality=85), "receipts")
    except (InvalidImage, OSError) as exc:  # disque plein, photo illisible : le ticket reste utilisable sans elle
        print(f"[storage] ticket non archivé : {exc}")
        return None
