from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

from app.core.config import is_pooled, settings


def make_engine(url: str, *, serverless: bool = False, **overrides) -> Engine:
    """Moteur SQLAlchemy adapté à l'hébergement.

    - Neon met la base en veille après 5 minutes sans requête : la première connexion
      peut prendre une seconde, d'où un délai de connexion large et `pool_pre_ping`.
    - Par le pooler de Neon (PgBouncer en mode transaction), on n'utilise pas les
      requêtes préparées côté serveur.
    - Sur Vercel, une instance traite peu de requêtes à la fois : petit pool, et des
      connexions renouvelées avant que Neon ne les ferme.
    """
    connect_args: dict = {"connect_timeout": 15}
    if is_pooled(url):
        connect_args["prepare_threshold"] = None
    options: dict = {"pool_pre_ping": True, "connect_args": connect_args}
    if serverless:
        options.update(pool_size=2, max_overflow=3, pool_recycle=240, pool_timeout=20)
    options.update(overrides)
    return create_engine(url, **options)


engine = make_engine(settings.database_url, serverless=settings.vercel)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)


class Base(DeclarativeBase):
    pass


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
