"""Pays des magasins et monnaie des prix (Pricer international)

- stores.country : pays du magasin (ISO 3166-1 alpha-2), d'OpenStreetMap. Les magasins déjà
  importés en Île-de-France sont marqués FR ; les autres le seront au prochain import de leur
  zone (ou par Open Prices). En attendant, un magasin sans pays compte en euros, comme avant.
- price_observations.currency : monnaie du prix (ISO 4217). Tous les prix existants sont en
  euros : l'app ne servait qu'en France et les prix Open Prices dans une autre monnaie étaient
  ignorés.

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-30
"""
import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("stores", sa.Column("country", sa.String(2), nullable=True))
    op.add_column("price_observations", sa.Column("currency", sa.String(3), server_default="EUR", nullable=False))
    op.execute("UPDATE stores SET country = 'FR' WHERE latitude BETWEEN 48.12 AND 49.24 AND longitude BETWEEN 1.44 AND 3.56")


def downgrade() -> None:
    op.drop_column("price_observations", "currency")
    op.drop_column("stores", "country")
