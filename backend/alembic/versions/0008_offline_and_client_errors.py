"""Relevés faits hors ligne et erreurs remontées par l'app

- price_observations.created_at : moment où le serveur reçoit le relevé. observed_at reste
  le moment du relevé en magasin, qui peut être antérieur quand l'app l'envoie en revenant
  en ligne ; les limites par heure se comptent sur created_at.
- client_errors : plantages de l'app (web ou téléphone), gardés 30 jours.

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-30
"""
import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("price_observations", sa.Column(
        "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=True))
    op.create_index("ix_observations_user_created", "price_observations", ["user_id", "created_at"])

    op.create_table(
        "client_errors",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("user_id", sa.String(100), nullable=True),
        sa.Column("platform", sa.String(20), nullable=False),
        sa.Column("app_version", sa.String(40), nullable=True),
        sa.Column("route", sa.String(200), nullable=True),
        sa.Column("message", sa.String(500), nullable=False),
        sa.Column("stack", sa.Text(), nullable=True),
        sa.Column("user_agent", sa.String(300), nullable=True),
    )
    op.create_index("ix_client_errors_created_at", "client_errors", ["created_at"])
    op.create_index("ix_client_errors_user_id", "client_errors", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_client_errors_user_id", table_name="client_errors")
    op.drop_index("ix_client_errors_created_at", table_name="client_errors")
    op.drop_table("client_errors")
    op.drop_index("ix_observations_user_created", table_name="price_observations")
    op.drop_column("price_observations", "created_at")
