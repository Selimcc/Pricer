"""Hébergement en ligne : Vercel (API), Neon (base), Vercel Blob (photos), OCR.space (tickets)."""
import io
import os
import subprocess
import sys
import threading
import tomllib
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from app import db as app_db
from app import migrate
from app.core.config import Settings, database_url_problem, is_pooled, normalize_database_url, settings
from app.jobs import worker
from app.models import Product
from app.routers import receipts as receipts_router
from app.services import storage
from app.services.providers import open_prices
from app.services.providers import sync_products_prices
from app.services.receipts import matching, ocr

BACKEND = Path(__file__).resolve().parent.parent
NEON_POOLED = "postgresql://neondb_owner:pw@ep-cool-sky-a1b2c3-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require"


def jpeg(size=(40, 30), exif=None) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, "white").save(buf, format="JPEG", **({"exif": exif} if exif else {}))
    return buf.getvalue()


# --- Base Neon ---------------------------------------------------------------------

def test_database_urls_from_neon_and_vercel():
    assert normalize_database_url(NEON_POOLED).startswith("postgresql+psycopg://neondb_owner:pw@ep-")
    assert normalize_database_url("postgres://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_database_url("postgresql+psycopg://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert is_pooled(NEON_POOLED) and not is_pooled(NEON_POOLED.replace("-pooler", ""))

    s = Settings(_env_file=None, DATABASE_URL=NEON_POOLED, DATABASE_URL_UNPOOLED=NEON_POOLED.replace("-pooler", ""))
    assert s.database_url.startswith("postgresql+psycopg://") and "-pooler" in s.database_url
    assert s.migration_database_url.startswith("postgresql+psycopg://") and "-pooler" not in s.migration_database_url
    assert s.database_configured


def test_bad_database_url_is_explained_without_leaking_it(monkeypatch, capsys):
    """Erreur vécue : seulement le mot de passe Neon collé dans DATABASE_URL."""
    assert database_url_problem(normalize_database_url(NEON_POOLED)) is None
    for bad in ("npg_s3cretPassw0rd", "", "neondb_owner:npg_s3cret@host/db", "https://example.com/db"):
        message = database_url_problem(bad)
        assert message and "s3cret" not in message

    # Build Vercel : il échoue avec une consigne claire, sans recopier la valeur
    monkeypatch.setattr(settings, "vercel_env", "production")
    monkeypatch.setattr(settings, "database_url", "npg_s3cretPassw0rd")
    monkeypatch.setattr(settings, "migration_database_url", "")
    monkeypatch.setattr(type(settings), "database_configured", property(lambda self: True))
    with pytest.raises(SystemExit) as stop:
        migrate.main(["--deploy"])
    out = capsys.readouterr()
    assert stop.value.code == 1 and "pas seulement le mot de passe" in out.err
    assert "s3cret" not in out.out + out.err


def test_api_starts_and_says_so_when_database_url_is_unusable():
    env = {**os.environ, "VERCEL": "1", "VERCEL_ENV": "production", "DATABASE_URL": "npg_s3cretPassw0rd"}
    code = (
        "from fastapi.testclient import TestClient\n"
        "from app.main import app\n"
        "data = TestClient(app).get('/health').json()\n"
        "assert data['database'] == 'invalid_url' and data['status'] == 'degraded', data\n"
        "print('ok')\n"
    )
    out = subprocess.run([sys.executable, "-c", code], cwd=BACKEND, env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert "DATABASE_URL n'est pas" in out.stderr and "s3cret" not in out.stdout + out.stderr


def test_engine_options_for_neon_pooler(monkeypatch):
    seen = {}
    monkeypatch.setattr(app_db, "create_engine", lambda url, **kw: seen.update(url=url, **kw))
    app_db.make_engine(normalize_database_url(NEON_POOLED), serverless=True)
    assert seen["connect_args"]["prepare_threshold"] is None  # PgBouncer en mode transaction
    assert seen["pool_pre_ping"] and seen["pool_recycle"] < 300 and seen["pool_size"] <= 3
    seen.clear()
    app_db.make_engine("postgresql+psycopg://u:p@localhost/db")
    assert "prepare_threshold" not in seen["connect_args"] and "pool_size" not in seen


def test_app_imports_on_vercel_without_touching_the_disk(tmp_path):
    """Sur Vercel le disque est en lecture seule et Tesseract absent : l'API doit démarrer quand même."""
    env = {**os.environ, "VERCEL": "1", "VERCEL_ENV": "production", "DATABASE_URL": NEON_POOLED,
           "UPLOAD_DIR": "/proc/pricer-nope/uploads", "OCR_ENGINE": "auto", "PATH": "/usr/bin:/bin"}
    env.pop("BLOB_READ_WRITE_TOKEN", None)
    code = (
        "from app.main import app\n"
        "from app.core.config import settings\n"
        "from app.db import engine\n"
        "assert not any(getattr(r, 'path', '') == '/uploads' for r in app.routes)\n"
        "assert settings.resolved_storage == 'none' and settings.api_key_everywhere\n"
        "assert engine.url.drivername == 'postgresql+psycopg'\n"
        "print('ok')\n"
    )
    out = subprocess.run([sys.executable, "-c", code], cwd=BACKEND, env=env, capture_output=True, text=True, timeout=60)
    assert out.returncode == 0, out.stderr
    assert out.stdout.strip().endswith("ok")


def test_requirements_match_pyproject():
    """Vercel lit pyproject.toml, Docker et la CI requirements.txt : mêmes versions partout."""
    pyproject = tomllib.loads((BACKEND / "pyproject.toml").read_text())
    requirements = [line.strip() for line in (BACKEND / "requirements.txt").read_text().splitlines()
                    if line.strip() and not line.startswith("#")]
    assert sorted(pyproject["project"]["dependencies"]) == sorted(requirements)
    assert pyproject["tool"]["vercel"]["entrypoint"] == "app.main:app"


# --- Clé d'accès -------------------------------------------------------------------

def test_vercel_requires_the_key_everywhere(client, monkeypatch):
    monkeypatch.setattr(settings, "app_api_key", "secret-123")
    monkeypatch.setattr(settings, "vercel", True)
    r = client.get("/stats")
    assert r.status_code == 401 and r.json()["detail"]["code"] == "api_key_required"
    assert client.get("/stats", headers={"X-Pricer-Key": "secret-123"}).status_code == 200
    # /ping sert à l'app pour vérifier la clé saisie
    assert client.get("/ping").status_code == 401
    assert client.get("/ping", headers={"X-Pricer-Key": "secret-123"}).json()["pong"] is True
    for open_path in ("/", "/health", "/docs", "/openapi.json", "/dashboard"):
        assert client.get(open_path).status_code == 200, open_path
    assert client.get("/").json()["health"] == "/health"


# --- Photos ------------------------------------------------------------------------

def test_storage_backend_is_chosen_from_the_environment():
    base = {"_env_file": None}
    assert Settings(**base).resolved_storage == "local"
    assert Settings(**base, vercel=True).resolved_storage == "none"
    assert Settings(**base, vercel=True, BLOB_READ_WRITE_TOKEN="vercel_blob_rw_x").resolved_storage == "vercel_blob"
    assert Settings(**base, vercel=True, blob_store_id="store_abc").resolved_storage == "vercel_blob"
    assert Settings(**base, storage_backend="none").resolved_storage == "none"
    assert Settings(**base, vercel=True).upload_limit_bytes == 4 * 1024 * 1024
    assert Settings(**base).upload_limit_bytes == 8 * 1024 * 1024
    assert not Settings(**base, vercel=True, blob_store_id="s").keeps_receipt_images
    assert Settings(**base).keeps_receipt_images


def test_photos_are_resized_and_stripped_of_gps():
    exif = Image.Exif()
    exif[0x8825] = {2: (48.0, 56.0, 49.2), 4: (2.0, 8.0, 42.0)}  # GPSInfo : latitude, longitude
    original = jpeg(size=(3200, 2400), exif=exif.tobytes())
    assert Image.open(io.BytesIO(original)).getexif().get(0x8825)

    out = Image.open(io.BytesIO(storage.normalize_image(original)))
    assert out.format == "JPEG" and max(out.size) == 1600
    assert not out.getexif().get(0x8825) and "exif" not in out.info
    with pytest.raises(storage.InvalidImage):
        storage.normalize_image(b"\x89PNG\r\n\x1a\nnot really")


def test_proof_photo_goes_to_vercel_blob(client, factory, monkeypatch):
    from vercel.blob import sync as blob

    calls = []

    def fake_put(pathname, body, **kw):
        calls.append((pathname, body, kw))
        return SimpleNamespace(url=f"https://store.public.blob.vercel-storage.com/{pathname}")

    monkeypatch.setattr(blob, "put_blob", fake_put)
    monkeypatch.setattr(settings, "storage_backend", "vercel_blob")
    p, s = factory.product(), factory.store()
    o = factory.price(p, s, 4.5, user_id="alice")

    r = client.post(f"/observations/{o.id}/proof", data={"user_id": "alice"}, files={"file": ("a.jpg", jpeg(), "image/jpeg")})
    assert r.status_code == 200
    pathname, body, kw = calls[0]
    assert r.json()["proof_image_url"] == f"https://store.public.blob.vercel-storage.com/{pathname}"
    assert pathname.startswith("proofs/") and body[:3] == b"\xff\xd8\xff"
    assert kw["access"] == "public" and kw["content_type"] == "image/jpeg"


def test_photo_storage_self_test(client, monkeypatch, tmp_path):
    from vercel.blob import sync as blob

    monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
    assert client.post("/health/photos").json() == {"photos": "ok", "backend": "local"}
    assert not list(tmp_path.rglob("*.jpg"))  # l'image de test est effacée

    deleted = []
    monkeypatch.setattr(settings, "storage_backend", "vercel_blob")
    monkeypatch.setattr(blob, "put_blob", lambda path, body, **kw: SimpleNamespace(url=f"https://b/{path}"))
    monkeypatch.setattr(blob, "delete_blob", lambda url: deleted.append(url))
    assert client.post("/health/photos").json()["photos"] == "ok" and deleted[0].startswith("https://b/healthcheck/")

    def refuse(*a, **kw):
        raise blob.BlobCredentialsError("no token")

    monkeypatch.setattr(blob, "put_blob", refuse)
    r = client.post("/health/photos").json()
    assert r["photos"] == "error" and "BlobCredentialsError" in r["detail"]


def test_photos_disabled_without_storage(client, factory, monkeypatch):
    monkeypatch.setattr(settings, "storage_backend", "none")
    factory.product(ean="3254381025887")
    r = client.post("/products/3254381025887/image", data={"user_id": "bob"},
                    files={"file": ("p.jpg", jpeg(), "image/jpeg")})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "photos_disabled"


def test_upload_limit_matches_vercel(client, factory, monkeypatch):
    monkeypatch.setattr(settings, "vercel", True)
    factory.product(ean="3254381025887")
    big = b"\xff\xd8\xff" + b"0" * (4 * 1024 * 1024 + 10)
    r = client.post("/products/3254381025887/image", data={"user_id": "bob"}, files={"file": ("p.jpg", big, "image/jpeg")})
    assert r.status_code == 413 and "4 Mo" in r.json()["detail"]["message"]


# --- Lecture des tickets -------------------------------------------------------------

def test_ocr_engine_selection(monkeypatch):
    monkeypatch.setattr(settings, "ocr_engine", "auto")
    monkeypatch.setattr(ocr, "tesseract_available", lambda: True)
    assert ocr.resolved_engine() == "tesseract"
    monkeypatch.setattr(ocr, "tesseract_available", lambda: False)
    monkeypatch.setattr(settings, "ocr_space_api_key", "")
    assert ocr.resolved_engine() is None
    monkeypatch.setattr(settings, "ocr_space_api_key", "K123")
    assert ocr.resolved_engine() == "ocrspace"
    monkeypatch.setattr(settings, "enable_ocr", False)
    assert ocr.resolved_engine() is None


def fake_ocrspace(monkeypatch, body, seen):
    def post(url, headers=None, data=None, files=None, timeout=None):
        seen.update(url=url, headers=headers, data=data, size=len(files["file"][1]))
        return httpx.Response(200, json=body, request=httpx.Request("POST", url))

    monkeypatch.setattr(settings, "ocr_engine", "ocrspace")
    monkeypatch.setattr(settings, "ocr_space_api_key", "K123")
    monkeypatch.setattr(ocr.httpx, "post", post)


def test_ocrspace_text_is_normalized(monkeypatch):
    seen = {}
    body = {"OCRExitCode": 1, "IsErroredOnProcessing": False,
            "ParsedResults": [{"ParsedText": "CARREFOUR\r\nNUTELLA 400G\t4,19\r\nTOTAL\t4,19\r\n"}]}
    fake_ocrspace(monkeypatch, body, seen)
    noisy = Image.effect_noise((2600, 5200), 90).convert("RGB")
    buf = io.BytesIO()
    noisy.save(buf, format="JPEG", quality=95)
    text = ocr.extract_text(buf.getvalue())
    assert text == "CARREFOUR\nNUTELLA 400G  4,19\nTOTAL  4,19\n"
    assert seen["headers"]["apikey"] == "K123" and seen["data"]["isTable"] == "true"
    assert seen["size"] <= ocr.OCR_SPACE_MAX_BYTES  # offre gratuite : 1 Mo maximum


def test_receipt_with_ocrspace_errors_are_readable(client, monkeypatch):
    seen = {}
    fake_ocrspace(monkeypatch, {"OCRExitCode": 3, "IsErroredOnProcessing": True, "ErrorMessage": ["quota"]}, seen)
    r = client.post("/receipts", data={"user_id": "alice"}, files={"file": ("t.jpg", jpeg((600, 1400)), "image/jpeg")})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "ocr_failed"

    monkeypatch.setattr(settings, "ocr_engine", "off")
    r = client.post("/receipts", data={"user_id": "alice"}, files={"file": ("t.jpg", jpeg(), "image/jpeg")})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "ocr_unavailable"


def test_receipt_rate_limit_is_counted_in_the_database(client, monkeypatch):
    monkeypatch.setattr(settings, "max_receipts_per_hour", 1)
    monkeypatch.setattr(receipts_router, "extract_text", lambda data: "CARREFOUR\nNUTELLA 400G   4,19\nTOTAL   4,19")
    send = lambda: client.post("/receipts", data={"user_id": "alice"},  # noqa: E731
                               files={"file": ("t.jpg", jpeg(), "image/jpeg")}).status_code
    assert send() == 201
    assert send() == 429


def test_receipt_matching_only_loads_lookalike_products(factory, db):
    lait = factory.product(ean="3428273980046", name="Lait demi-écrémé", brand="Lactel", quantity="1 L")
    factory.product(ean="3017620422003", name="Nutella", brand="Ferrero")
    factory.product(ean="5449000000996", name="Coca-Cola", brand="Coca-Cola")
    lait_bio = factory.product(ean="3033490004743", name="Lait bio", brand="Candia")
    found = matching.candidates_for(db, "LAIT DEMI ECR LACTEL")
    assert [p.id for p in found] == [lait.id, lait_bio.id]  # le plus de mots en commun d'abord
    assert matching.find_match(db, "carrefour", "LAIT DEMI ECR LACTEL")[0].id == lait.id
    assert matching.candidates_for(db, "1,5L 2X") == []


def test_product_search_uses_the_trigram_index(db, factory):
    """La colonne calculée est remplie par PostgreSQL et indexée en trigrammes (migration 0007)."""
    from sqlalchemy import select, text

    from app.models import Product as P

    p = factory.product(name="Pâtes Coquillettes", brand="Panzani")
    assert db.scalar(text("SELECT search_text FROM products WHERE id = :id"), {"id": p.id}) == "pates coquillettes panzani"
    db.execute(text("SET enable_seqscan = off"))
    query = select(P.id).where(P.search_text.like("%lait%"))
    compiled = query.compile(db.get_bind(), compile_kwargs={"literal_binds": True})
    plan = "\n".join(db.scalars(text(f"EXPLAIN {compiled}")).all())
    db.rollback()
    assert "ix_products_search_trgm" in plan


# --- Prix Open Prices en parallèle --------------------------------------------------------

def test_list_prices_are_fetched_in_parallel(factory, db, monkeypatch):
    monkeypatch.setattr(settings, "enable_open_prices", True)
    products = [factory.product(ean=ean, name=f"P{i}") for i, ean in
                enumerate(["3017620422003", "5449000000996", "3254381025887", "3428273980046"])]
    threads, started = set(), threading.Barrier(2, timeout=5)

    def fake_fetch(self, ean):
        threads.add(threading.get_ident())
        if ean in ("3017620422003", "5449000000996"):
            started.wait()  # ne passe que si deux appels tournent en même temps
        if ean == "3254381025887":
            raise httpx.ConnectError("réseau")
        return []

    monkeypatch.setattr(open_prices.OpenPricesProvider, "fetch", fake_fetch)
    sync_products_prices(db, products)
    assert len(threads) >= 2
    synced = {p.ean: p.prices_synced_at is not None for p in db.query(Product).all()}
    assert synced == {"3017620422003": True, "5449000000996": True, "3254381025887": False, "3428273980046": True}


# --- Tâches de nuit et migrations -----------------------------------------------------------

def test_worker_once_runs_every_enabled_task(monkeypatch):
    ran = []
    monkeypatch.setattr(worker, "TASKS", [
        ("a", lambda: ran.append("a"), lambda: True, "daily"),
        ("b", lambda: 1 / 0, lambda: True, "daily"),
        ("c", lambda: ran.append("c"), lambda: False, "daily"),
    ])
    assert worker.run_all() == {"a": "ok", "b": "échec", "c": "désactivée"}
    assert ran == ["a"]


def test_vercel_build_migrates_production_only(monkeypatch, capsys):
    calls = []
    monkeypatch.setattr(migrate, "upgrade_database", lambda *a: calls.append("upgrade"))
    monkeypatch.setattr(settings, "vercel_env", "preview")
    migrate.main(["--deploy"])
    assert calls == [] and "base non modifiée" in capsys.readouterr().out
    monkeypatch.setattr(settings, "vercel_env", "production")
    migrate.main(["--deploy"])
    assert calls == ["upgrade"]
    monkeypatch.setattr(settings, "vercel_env", "preview")
    monkeypatch.setattr(settings, "migrate_on_build", True)
    migrate.main(["--deploy"])
    assert calls == ["upgrade", "upgrade"]
    # Premier déploiement, base pas encore reliée : le build passe quand même
    monkeypatch.setattr(type(settings), "database_configured", property(lambda self: False))
    migrate.main(["--deploy"])
    assert calls == ["upgrade", "upgrade"] and "Aucune base reliée" in capsys.readouterr().out


def test_health_reports_schema_and_services(client, monkeypatch):
    data = client.get("/health").json()
    assert data["status"] == "ok" and data["schema"] == "ok" and data["photos"] == "local"
    monkeypatch.setattr(migrate, "head_revision", lambda: "9999")
    data = client.get("/health").json()
    assert data["status"] == "degraded" and data["schema"] == "migration_needed"


def test_database_errors_become_readable_503(client, monkeypatch):
    from sqlalchemy.exc import OperationalError

    from app.routers import system

    def broken(*a, **kw):
        raise OperationalError("SELECT 1", {}, Exception("server closed the connection"))

    monkeypatch.setattr(system, "select", broken)
    r = client.get("/stats")
    assert r.status_code == 503 and r.json()["detail"]["code"] == "database_unavailable"

