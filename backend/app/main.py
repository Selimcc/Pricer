import hmac
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import OperationalError

from app.core.config import settings
from app.core.i18n import set_language, tr
from app.routers import client_errors, deals, imports, observations, products, receipts, stores, system, users
from app.routers.system import API_VERSION
from app.services.receipts import ocr

app = FastAPI(
    title="Pricer API",
    version=API_VERSION,
    description=(
        "Prix alimentaires communautaires, géolocalisés et vérifiables. "
        "Sources : relevés de la communauté, Open Prices (ODbL), magasins OpenStreetMap (ODbL)."
    ),
)

# Toujours ouverts : vérifier que le serveur répond, lire la doc, afficher le tableau de bord
# (qui demande lui-même la clé pour charger ses chiffres).
PUBLIC_PATHS = ("/", "/health", "/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json", "/dashboard")
PUBLIC_PREFIXES = ("/uploads/",)


def key_required(request: Request) -> bool:
    if not settings.app_api_key or request.method == "OPTIONS":
        return False
    path = request.url.path
    if path in PUBLIC_PATHS or path.startswith(PUBLIC_PREFIXES):
        return False
    # En ligne (Vercel) : partout. Serveur maison : seulement ce qui arrive d'Internet par le
    # tunnel Cloudflare (en-tête Cf-Connecting-Ip) ; le Wi-Fi de la maison n'a pas besoin de clé.
    return settings.api_key_everywhere or "cf-connecting-ip" in request.headers


@app.middleware("http")
async def require_api_key(request: Request, call_next):
    if key_required(request):
        given = request.headers.get("x-pricer-key", "")
        if not hmac.compare_digest(given.encode(), settings.app_api_key.encode()):
            return JSONResponse(
                status_code=401,
                content={"detail": {"code": "api_key_required",
                                    "message": tr("Clé d'accès manquante ou invalide (Moi → Serveur → Clé d'accès).")}},
            )
    return await call_next(request)


@app.middleware("http")
async def message_language(request: Request, call_next):
    """Langue des messages (Accept-Language envoyé par l'app). Ajouté après : il enveloppe le contrôle de la clé."""
    set_language(request.headers.get("accept-language"))
    return await call_next(request)


# Ajoutés après : ils enveloppent le contrôle de la clé (un refus 401 garde ses en-têtes CORS)
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"] if settings.cors_origins == "*" else settings.cors_origins.split(","),
    allow_credentials=settings.cors_origins != "*",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(OperationalError)
async def database_unavailable(request: Request, exc: OperationalError):
    # Neon endormi qui tarde à se réveiller, quota atteint, base injoignable…
    print(f"[db] {request.method} {request.url.path} : {exc.orig!r}")
    return JSONResponse(
        status_code=503,
        content={"detail": {"code": "database_unavailable",
                            "message": tr("La base de données ne répond pas. Réessaie dans quelques secondes.")}},
    )


@app.exception_handler(Exception)
async def unexpected_error(request: Request, exc: Exception):
    print(f"[error] {request.method} {request.url.path} : {exc!r}")
    return JSONResponse(
        status_code=500,
        content={"detail": {"code": "server_error", "message": tr("Erreur inattendue du serveur. Réessaie dans un moment.")}},
    )


for router in (system.router, products.router, stores.router, observations.router, deals.router, receipts.router,
               users.router, client_errors.router, imports.router):
    app.include_router(router)

# Photos sur le disque (serveur maison) : servies directement. Sur Vercel, elles sont chez Vercel Blob.
if settings.resolved_storage == "local":
    Path(settings.upload_dir).mkdir(parents=True, exist_ok=True)
    app.mount("/uploads", StaticFiles(directory=settings.upload_dir), name="uploads")

print(
    f"[pricer] API {API_VERSION} · {'Vercel' if settings.vercel else 'serveur'} · "
    f"photos : {settings.resolved_storage} · tickets : {ocr.resolved_engine() or 'désactivés'} · "
    f"clé : {'partout' if settings.app_api_key and settings.api_key_everywhere else 'tunnel' if settings.app_api_key else 'aucune'}",
    flush=True,
)
