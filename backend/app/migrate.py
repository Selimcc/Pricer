"""Met la base à jour (migrations Alembic), puis ajoute la démo si SEED_DEMO=true.

    python -m app.migrate            # Docker (au démarrage), ou à la main vers Neon
    python -m app.migrate --deploy   # build Vercel : seulement pour la production

Les bases créées avant la V0.4 (par create_all, sans Alembic) sont reconnues et
« tamponnées » en révision 0001 : leurs données sont conservées puis migrées.

Pour Neon, la migration passe par la connexion directe (DATABASE_URL_UNPOOLED,
remplie par l'intégration Vercel) plutôt que par le pooler.
"""
import argparse
import sys
from functools import lru_cache
from pathlib import Path

from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, pool
from sqlalchemy.engine import Engine
from sqlalchemy.exc import OperationalError

from app.core.config import database_url_problem, settings
from app.db import make_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent


def alembic_config() -> Config:
    cfg = Config(str(BACKEND_DIR / "alembic.ini"))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    return cfg


@lru_cache
def head_revision() -> str | None:
    """Dernière migration connue du code (comparée à la base par /health)."""
    return ScriptDirectory.from_config(alembic_config()).get_current_head()


def migration_engine() -> Engine:
    url = settings.migration_database_url or settings.database_url
    return make_engine(url, poolclass=pool.NullPool)


def upgrade_database(engine: Engine | None = None) -> None:
    cfg = alembic_config()
    with (engine or migration_engine()).begin() as connection:
        cfg.attributes["connection"] = connection
        tables = set(inspect(connection).get_table_names())
        if "products" in tables and "alembic_version" not in tables:
            print("[migrate] Base V0.2 détectée : marquage en révision 0001 avant migration.")
            command.stamp(cfg, "0001")
        command.upgrade(cfg, "head")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Met la base de données à jour.")
    parser.add_argument("--deploy", action="store_true",
                        help="build Vercel : migre la production, laisse les prévisualisations (MIGRATE_ON_BUILD pour forcer)")
    args = parser.parse_args(argv)

    if args.deploy and not settings.migrate_this_deploy:
        print(f"[migrate] Déploiement « {settings.vercel_env or 'local'} » : base non modifiée "
              "(MIGRATE_ON_BUILD=true pour migrer quand même).")
        return
    if args.deploy and not settings.database_configured:
        # Premier déploiement, base Neon pas encore reliée : l'API se déploie, /health dira « database: error »
        print("[migrate] Aucune base reliée au projet (DATABASE_URL absente) : migration ignorée. "
              "Relie la base Neon dans l'onglet Storage de Vercel, puis redéploie.")
        return
    problem = database_url_problem(settings.migration_database_url or settings.database_url,
                                   "DATABASE_URL_UNPOOLED" if settings.migration_database_url else "DATABASE_URL")
    if problem:
        print(f"[migrate] {problem}", file=sys.stderr)
        raise SystemExit(1)
    try:
        upgrade_database()
    except OperationalError as exc:
        print(f"[migrate] Base injoignable : {exc.orig}\n"
              "[migrate] Vérifie DATABASE_URL (et DATABASE_URL_UNPOOLED) : sur Vercel, relie la base Neon au projet "
              "dans l'onglet Storage pour qu'elles soient remplies.", file=sys.stderr)
        raise SystemExit(1) from exc

    if settings.seed_demo:
        from app.seed import seed

        seed()
    print(f"[migrate] Base à jour (révision {head_revision()}).")


if __name__ == "__main__":
    main()
