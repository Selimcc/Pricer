"""Recherche rapide de produits par morceau de mot (rapprochement des tickets de caisse)

Colonne calculée `search_text` (nom et marque en minuscules, sans accents) et index
trigrammes (pg_trgm, disponible sur Neon comme dans l'image PostGIS) : « LIKE '%lait%' »
ne recalcule plus rien et ne parcourt plus tout le catalogue, qui compte des dizaines de
milliers de fiches avec l'import Open Prices.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-30
"""
import sqlalchemy as sa
from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None

SEARCH_TEXT = ("translate(lower(coalesce(name, '') || ' ' || coalesce(brand, '')), "
               "'àâäáãéèêëíìîïóòôöõúùûüçñœ', 'aaaaaeeeeiiiiooooouuuucno')")


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS pg_trgm")
    op.add_column("products", sa.Column("search_text", sa.Text(), sa.Computed(SEARCH_TEXT, persisted=True), nullable=True))
    op.execute("CREATE INDEX ix_products_search_trgm ON products USING gin (search_text gin_trgm_ops)")


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS ix_products_search_trgm")
    op.drop_column("products", "search_text")
