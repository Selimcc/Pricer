"""Réglages de l'API, lus dans les variables d'environnement (ou un fichier .env).

Deux hébergements sont prévus avec le même code :
- en ligne : Vercel (l'API) + Neon (PostgreSQL) + Vercel Blob (photos) ;
- serveur maison : Docker Compose (API, base, tâches de nuit, tunnel Cloudflare).
Les valeurs « auto » choisissent le bon comportement selon l'endroit où tourne l'API.
"""
from typing import Literal
from urllib.parse import urlsplit

from pydantic import AliasChoices, Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

LOCAL_DATABASE_URL = "postgresql+psycopg://grocery:grocery_dev_password@localhost:5432/grocery"


def normalize_database_url(url: str) -> str:
    """Neon et Vercel donnent « postgres://… » ou « postgresql://… » : SQLAlchemy veut le pilote psycopg."""
    url = (url or "").strip()
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


def is_pooled(url: str) -> bool:
    """Connexion par le pooler PgBouncer de Neon (hôte « ep-…-pooler.… »)."""
    try:
        return "-pooler" in (urlsplit(url).hostname or "")
    except ValueError:
        return False


def database_url_problem(url: str, name: str = "DATABASE_URL") -> str | None:
    """Ce qui cloche dans l'adresse de la base, sans jamais la recopier : elle contient le mot de passe.

    Erreur classique : coller seulement le mot de passe Neon (« npg_… ») au lieu de la chaîne complète.
    """
    try:
        parts = urlsplit(url)
        if parts.scheme.startswith("postgresql") and parts.hostname:
            return None
    except ValueError:
        pass
    return (f"{name} n'est pas une chaîne de connexion PostgreSQL complète. Colle toute la chaîne "
            "(postgresql://utilisateur:mot-de-passe@hôte/base?sslmode=require, Neon → Connect), "
            "pas seulement le mot de passe.")


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # --- Base de données ----------------------------------------------------
    # Neon : l'intégration Vercel remplit DATABASE_URL (pooler) et DATABASE_URL_UNPOOLED (directe).
    database_url: str = Field(LOCAL_DATABASE_URL, validation_alias=AliasChoices("DATABASE_URL", "POSTGRES_URL"))
    # Connexion directe pour les migrations ; à défaut, DATABASE_URL.
    migration_database_url: str = Field(
        "", validation_alias=AliasChoices("MIGRATION_DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING"))
    # Build Vercel : migrer la base ? Par défaut seulement pour la production (pas les prévisualisations).
    migrate_on_build: bool | None = None

    # --- Hébergement (variables posées par Vercel lui-même) -----------------
    vercel: bool = False
    vercel_env: str = ""

    cors_origins: str = "*"

    # Clé d'accès (en-tête X-Pricer-Key). Vide = API ouverte.
    # Exigée partout sur Vercel ; sur le serveur maison, seulement pour ce qui arrive par le tunnel Cloudflare.
    app_api_key: str = ""
    require_api_key: bool | None = None

    # Magasins et prix fictifs dans Paris centre (démonstration). Désactivé par défaut : données réelles.
    seed_demo: bool = False

    # --- Sources externes (désactivables hors ligne ou en test) -------------
    enable_openfoodfacts: bool = True
    enable_open_prices: bool = True
    # Prix relevés sur les sites des enseignes par la tâche des courses (source « online ») :
    # affichés avec le nom du site. false les masque sans les supprimer.
    show_online_prices: bool = True
    enable_osm_import: bool = True
    http_user_agent: str = "Pricer/0.11 (github.com/Selimcc/Pricer)"
    # Serveurs Overpass (magasins OpenStreetMap), essayés dans l'ordre ; vide = choix automatique.
    overpass_urls: str = Field("", validation_alias=AliasChoices("OVERPASS_URLS", "OVERPASS_URL"))
    open_prices_url: str = "https://prices.openfoodfacts.org/api/v1"

    # Fenêtres de temps
    open_prices_sync_hours: int = 12
    osm_area_refresh_days: int = 30
    price_max_age_days: int = 120

    # Contribution
    gps_verified_radius_m: float = 500.0
    gps_max_distance_km: float = 5.0
    max_contributions_per_hour: int = 40
    max_receipts_per_hour: int = 20
    max_client_errors_per_hour: int = 20
    # Relevé fait hors ligne : accepté s'il a moins de 3 jours (les prix ont pu changer depuis)
    offline_max_age_hours: int = 72
    # Anti-gaspi : un produit à date courte reste affiché 48 h après son relevé ou la dernière
    # confirmation « toujours là »
    deals_max_age_hours: int = 48
    client_errors_keep_days: int = 30

    # --- Photos ---------------------------------------------------------------
    # auto : Vercel Blob s'il est relié au projet, sinon le disque (serveur maison), sinon pas de photos.
    storage_backend: Literal["auto", "local", "vercel_blob", "none"] = "auto"
    blob_read_write_token: str = Field(
        "", validation_alias=AliasChoices("BLOB_READ_WRITE_TOKEN", "VERCEL_BLOB_READ_WRITE_TOKEN"))
    blob_store_id: str = ""
    upload_dir: str = "/app/uploads"
    # Tickets de caisse : dossier privé, jamais servi. Inutiles une fois lus : pas gardés en ligne.
    receipts_dir: str = "/app/receipts"
    keep_receipt_images: bool | None = None
    max_upload_mb: int = 8

    # --- Lecture des tickets (OCR) ---------------------------------------------
    # auto : Tesseract s'il est installé (Docker), sinon OCR.space si une clé est fournie (Vercel).
    ocr_engine: Literal["auto", "tesseract", "ocrspace", "off"] = "auto"
    enable_ocr: bool = True
    ocr_languages: str = "fra"
    ocr_space_api_key: str = ""
    ocr_space_url: str = "https://api.ocr.space/parse/image"
    ocr_space_engine: int = 2
    ocr_space_language: str = "auto"
    ocr_space_timeout_s: float = 30.0

    # Dossier de travail des tâches de fond (exports téléchargés)
    data_dir: str = "/app/data"

    # Import complet d'Open Prices (export quotidien) pour une zone.
    # Zone = « lat_min,lon_min,lat_max,lon_max » ; par défaut l'Île-de-France.
    open_prices_export_url: str = "https://prices.openfoodfacts.org/data/prices.jsonl.gz"
    import_bbox: str = "48.12,1.44,49.24,3.56"
    open_prices_import_days: int = 365

    # Service « worker » (Docker) : heure UTC de la tournée de nuit. En ligne : GitHub Actions.
    worker_hour_utc: int = 2

    @field_validator("database_url", "migration_database_url")
    @classmethod
    def _psycopg_driver(cls, value: str) -> str:
        return normalize_database_url(value)

    # --- Valeurs déduites -----------------------------------------------------

    @property
    def api_key_everywhere(self) -> bool:
        return self.vercel if self.require_api_key is None else self.require_api_key

    @property
    def overpass_endpoints(self) -> list[str]:
        if self.overpass_urls.strip():
            return [url.strip() for url in self.overpass_urls.split(",") if url.strip()]
        # overpass-api.de bloque une partie d'AWS (donc Vercel) et n'accepte pas les applis hébergées
        # sur ce genre de plateforme : en ligne, on passe directement par les miroirs publics.
        mirrors = ["https://ovp.dresel.systems/api/interpreter",
                   "https://overpass.private.coffee/api/interpreter"]
        return mirrors if self.vercel else ["https://overpass-api.de/api/interpreter", *mirrors]

    @property
    def blob_configured(self) -> bool:
        return bool(self.blob_read_write_token or self.blob_store_id)

    @property
    def resolved_storage(self) -> str:
        if self.storage_backend != "auto":
            return self.storage_backend
        if self.blob_configured:
            return "vercel_blob"
        return "none" if self.vercel else "local"

    @property
    def keeps_receipt_images(self) -> bool:
        if self.keep_receipt_images is not None:
            return self.keep_receipt_images and self.resolved_storage == "local"
        return self.resolved_storage == "local"

    @property
    def upload_limit_bytes(self) -> int:
        # Vercel refuse les requêtes de plus de 4,5 Mo (formulaire compris) avant même l'API.
        megabytes = min(self.max_upload_mb, 4) if self.vercel else self.max_upload_mb
        return megabytes * 1024 * 1024

    @property
    def database_configured(self) -> bool:
        """DATABASE_URL (ou POSTGRES_URL) fournie par l'environnement, et pas la valeur par défaut."""
        return "database_url" in self.model_fields_set

    @property
    def migrate_this_deploy(self) -> bool:
        if self.migrate_on_build is not None:
            return self.migrate_on_build
        return self.vercel_env == "production"


settings = Settings()
