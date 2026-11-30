"""Lecture du texte d'une photo de ticket de caisse.

Deux moteurs, même résultat (le texte brut, ligne par ligne) :
- « tesseract » : gratuit et local, installé dans l'image Docker du serveur maison ;
- « ocrspace » : l'API gratuite d'OCR.space (25 000 lectures par mois), pour un
  hébergement sans Tesseract comme Vercel. Clé gratuite dans OCR_SPACE_API_KEY.

OCR_ENGINE=auto (défaut) prend Tesseract s'il est installé, sinon OCR.space si une
clé est fournie. Le reste du parcours (analyse, rapprochement) ne change pas.
"""
import io
import shutil

import httpx

from app.core.config import settings

# Offre gratuite d'OCR.space : 1 Mo par image
OCR_SPACE_MAX_BYTES = 1_000_000


class OcrUnavailable(RuntimeError):
    """Aucun moteur de lecture n'est configuré sur ce serveur."""


class OcrFailed(RuntimeError):
    """Le moteur n'a pas pu lire cette photo (service saturé, quota atteint…)."""


def _prepare(image_bytes: bytes):
    from PIL import Image, ImageOps

    img = Image.open(io.BytesIO(image_bytes))
    img = ImageOps.exif_transpose(img)  # photo de téléphone : remettre à l'endroit
    img = ImageOps.grayscale(img)
    # Les tickets sont étroits : on vise ~1600 px de large pour des caractères lisibles
    if img.width < 1400:
        ratio = 1600 / img.width
        img = img.resize((1600, int(img.height * ratio)))
    elif img.width > 2400:
        ratio = 2000 / img.width
        img = img.resize((2000, int(img.height * ratio)))
    return ImageOps.autocontrast(img, cutoff=2)


def tesseract_available() -> bool:
    if shutil.which("tesseract") is None:
        return False
    try:
        import pytesseract  # noqa: F401
    except ImportError:
        return False
    return True


def resolved_engine() -> str | None:
    """Moteur réellement utilisé, ou None si la lecture des tickets est impossible ici."""
    engine = settings.ocr_engine if settings.enable_ocr else "off"
    if engine == "auto":
        if tesseract_available():
            return "tesseract"
        return "ocrspace" if settings.ocr_space_api_key else None
    return None if engine == "off" else engine


def extract_text(image_bytes: bytes) -> str:
    engine = resolved_engine()
    if engine is None:
        raise OcrUnavailable("La lecture des tickets n'est pas activée sur ce serveur.")
    if engine == "ocrspace":
        return _ocrspace(image_bytes)
    return _tesseract(image_bytes)


def _tesseract(image_bytes: bytes) -> str:
    try:
        import pytesseract
    except ImportError as exc:
        raise OcrUnavailable("Moteur de lecture absent (pytesseract).") from exc
    try:
        image = _prepare(image_bytes)
        # psm 4 : une colonne de texte de tailles variables, le cas d'un ticket
        return pytesseract.image_to_string(image, lang=settings.ocr_languages, config="--psm 4")
    except pytesseract.TesseractNotFoundError as exc:
        raise OcrUnavailable("Tesseract n'est pas installé sur ce serveur.") from exc


def _jpeg_under(img, max_bytes: int) -> bytes:
    """JPEG le plus net possible sous la taille maximale acceptée par le service."""
    quality = 85
    while True:
        buf = io.BytesIO()
        img.save(buf, format="JPEG", quality=quality, optimize=True)
        data = buf.getvalue()
        if len(data) <= max_bytes or img.width < 700:
            return data
        if quality > 55:
            quality -= 10
        else:
            img = img.resize((int(img.width * 0.85), int(img.height * 0.85)))


def _ocrspace(image_bytes: bytes) -> str:
    if not settings.ocr_space_api_key:
        raise OcrUnavailable("Clé OCR.space manquante (OCR_SPACE_API_KEY).")
    payload = _jpeg_under(_prepare(image_bytes), OCR_SPACE_MAX_BYTES)
    form = {
        "OCREngine": str(settings.ocr_space_engine),
        "isTable": "true",  # texte rendu ligne par ligne : le format d'un ticket
        "detectOrientation": "true",
        "scale": "true",
    }
    if settings.ocr_space_language and settings.ocr_space_language != "auto":
        form["language"] = settings.ocr_space_language
    try:
        response = httpx.post(
            settings.ocr_space_url,
            headers={"apikey": settings.ocr_space_api_key, "User-Agent": settings.http_user_agent},
            data=form,
            files={"file": ("ticket.jpg", payload, "image/jpeg")},
            timeout=settings.ocr_space_timeout_s,
        )
        response.raise_for_status()
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        print(f"[ocr] OCR.space injoignable : {exc}")
        raise OcrFailed("Le service de lecture des tickets ne répond pas. Réessaie dans un moment.") from exc

    if not isinstance(body, dict) or body.get("IsErroredOnProcessing") or body.get("OCRExitCode") not in (1, 2):
        detail = body.get("ErrorMessage") if isinstance(body, dict) else body
        print(f"[ocr] OCR.space a échoué : {detail}")
        raise OcrFailed("Le ticket n'a pas pu être lu par le service de lecture. Réessaie dans un moment.")

    text = "\n".join((r.get("ParsedText") or "") for r in body.get("ParsedResults") or [])
    # Mode tableau : colonnes séparées par des tabulations, lignes par \r\n
    return text.replace("\r\n", "\n").replace("\t", "  ")
