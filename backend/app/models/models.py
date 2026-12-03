from datetime import datetime, timezone
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    Computed,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.db import Base


def utcnow():
    return datetime.now(timezone.utc)


# Valeurs autorisées (gardées en String plutôt qu'en ENUM Postgres pour
# pouvoir en ajouter sans migration lourde).
# « online » : prix lus sur les sites des enseignes (phase de test, jamais publics)
PRICE_SOURCES = ("community", "receipt", "open_prices", "online", "demo")
PROMOTION_TYPES = ("sale", "loyalty", "multi_buy", "bundle", "clearance", "coupon", "other")

PRODUCT_SEARCH_TEXT = ("translate(lower(coalesce(name, '') || ' ' || coalesce(brand, '')), "
                       "'àâäáãéèêëíìîïóòôöõúùûüçñœ', 'aaaaaeeeeiiiiooooouuuucno')")


class Product(Base):
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    ean: Mapped[str] = mapped_column(String(32), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    brand: Mapped[str | None] = mapped_column(String(255), nullable=True)
    quantity: Mapped[str | None] = mapped_column(String(100), nullable=True)
    image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    # Quantité normalisée pour le prix au kilo / litre / unité
    quantity_value: Mapped[Decimal | None] = mapped_column(Numeric(10, 3), nullable=True)
    quantity_unit: Mapped[str | None] = mapped_column(String(8), nullable=True)  # g | ml | unit
    nutriscore_grade: Mapped[str | None] = mapped_column(String(2), nullable=True)
    source: Mapped[str] = mapped_column(String(20), default="off", server_default="off")
    prices_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Contributions au catalogue maison
    created_by: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    image_added_by: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    created_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=utcnow, nullable=True)
    # Nom et marque en minuscules, sans accents, calculés par PostgreSQL (migration 0007) et indexés
    # en trigrammes : sert à retrouver un produit à partir d'une ligne de ticket abrégée.
    search_text: Mapped[str | None] = mapped_column(
        Text, Computed(PRODUCT_SEARCH_TEXT, persisted=True), nullable=True, deferred=True)


class Store(Base):
    __tablename__ = "stores"
    __table_args__ = (UniqueConstraint("osm_type", "osm_id", name="uq_stores_osm"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    chain: Mapped[str] = mapped_column(String(100), index=True)
    name: Mapped[str] = mapped_column(String(255))
    address: Mapped[str | None] = mapped_column(String(500), nullable=True)
    city: Mapped[str | None] = mapped_column(String(100), nullable=True)
    postcode: Mapped[str | None] = mapped_column(String(10), nullable=True)
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    osm_type: Mapped[str | None] = mapped_column(String(10), nullable=True)  # node | way | relation
    osm_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    shop_type: Mapped[str | None] = mapped_column(String(40), nullable=True)  # supermarket, convenience…
    source: Mapped[str] = mapped_column(String(20), default="demo", server_default="demo")
    # Pays (ISO 3166-1 alpha-2), d'OpenStreetMap ; il donne la monnaie des prix relevés ici.
    country: Mapped[str | None] = mapped_column(String(2), nullable=True)


class PriceObservation(Base):
    __tablename__ = "price_observations"
    __table_args__ = (
        UniqueConstraint("source", "external_id", name="uq_observations_source_external"),
        Index("ix_observations_product_store_date", "product_id", "store_id", "observed_at"),
        Index("ix_observations_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"), index=True)
    store_id: Mapped[int] = mapped_column(ForeignKey("stores.id"), index=True)
    user_id: Mapped[str] = mapped_column(String(100), default="demo-user")
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    # Monnaie du prix (ISO 4217) : on ne compare jamais deux monnaies.
    currency: Mapped[str] = mapped_column(String(3), default="EUR", server_default="EUR")
    is_promotion: Mapped[bool] = mapped_column(Boolean, default=False)
    promotion_type: Mapped[str | None] = mapped_column(String(20), nullable=True)
    promotion_label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    regular_price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    proof_image_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    latitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float, nullable=True)
    gps_distance_m: Mapped[float | None] = mapped_column(Float, nullable=True)
    gps_verified: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    flagged: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    source: Mapped[str] = mapped_column(String(20), default="community", server_default="community")
    # Relevés de l'app : « app:<identifiant tiré par l'app> », pour qu'un envoi rejoué (réseau
    # coupé au mauvais moment, relevé fait hors ligne) ne crée pas de doublon.
    external_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # Moment du relevé en magasin ; un relevé fait hors ligne arrive plus tard (created_at).
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    created_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=utcnow, server_default=func.now(), nullable=True)


class ObservationVote(Base):
    __tablename__ = "observation_votes"
    __table_args__ = (UniqueConstraint("observation_id", "user_id", name="uq_votes_observation_user"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    observation_id: Mapped[int] = mapped_column(ForeignKey("price_observations.id"), index=True)
    user_id: Mapped[str] = mapped_column(String(100))
    vote: Mapped[int] = mapped_column(Integer)  # +1 confirmé, -1 incorrect
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class OsmImportArea(Base):
    """Zones déjà importées depuis OpenStreetMap (évite de rappeler Overpass)."""

    __tablename__ = "osm_import_areas"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    latitude: Mapped[float] = mapped_column(Float)
    longitude: Mapped[float] = mapped_column(Float)
    radius_km: Mapped[float] = mapped_column(Float)
    store_count: Mapped[int] = mapped_column(Integer, default=0)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ShoppingListItem(Base):
    __tablename__ = "shopping_list_items"
    __table_args__ = (UniqueConstraint("user_id", "product_id", name="uq_list_user_product"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[str] = mapped_column(String(100), index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    quantity: Mapped[int] = mapped_column(Integer, default=1)
    checked: Mapped[bool] = mapped_column(Boolean, default=False)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Receipt(Base):
    """Ticket de caisse photographié. L'image reste privée (jamais servie publiquement)."""

    __tablename__ = "receipts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    user_id: Mapped[str] = mapped_column(String(100), index=True)
    store_id: Mapped[int | None] = mapped_column(ForeignKey("stores.id"), nullable=True)
    detected_chain: Mapped[str | None] = mapped_column(String(100), nullable=True)
    image_path: Mapped[str | None] = mapped_column(Text, nullable=True)
    raw_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    purchased_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    total: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="parsed")  # parsed | published
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ReceiptLine(Base):
    __tablename__ = "receipt_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    receipt_id: Mapped[int] = mapped_column(ForeignKey("receipts.id", ondelete="CASCADE"), index=True)
    position: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(String(255))
    quantity: Mapped[Decimal] = mapped_column(Numeric(10, 3), default=1)
    unit_price: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    line_total: Mapped[Decimal] = mapped_column(Numeric(10, 2))
    discount: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    discount_label: Mapped[str | None] = mapped_column(String(255), nullable=True)
    is_weighted: Mapped[bool] = mapped_column(Boolean, default=False)
    product_id: Mapped[int | None] = mapped_column(ForeignKey("products.id"), nullable=True)
    match_source: Mapped[str | None] = mapped_column(String(20), nullable=True)  # mapping | fuzzy | user
    match_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | ignored | published
    observation_id: Mapped[int | None] = mapped_column(ForeignKey("price_observations.id"), nullable=True)


class ReceiptLabelMapping(Base):
    """Mémoire collective : « chez Leclerc, la ligne CRISTALINE 1,5L = tel code-barres ».

    Chaque ticket validé enrichit cette table ; les tickets suivants de tous
    les utilisateurs se remplissent tout seuls.
    """

    __tablename__ = "receipt_label_mappings"
    __table_args__ = (UniqueConstraint("chain_key", "label_key", name="uq_receipt_mapping"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    chain_key: Mapped[str] = mapped_column(String(100))
    label_key: Mapped[str] = mapped_column(String(255), index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    uses: Mapped[int] = mapped_column(Integer, default=1)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class OnlineOffer(Base):
    """Dernier prix lu sur le site d'une enseigne pour un produit (ou son absence).

    Sert de cache : un site n'est jamais interrogé deux fois de suite pour le
    même produit. Les relevés affichés dans l'app sont recopiés d'ici vers les
    magasins de l'enseigne autour de l'utilisateur (source « online »).
    """

    __tablename__ = "online_offers"
    __table_args__ = (UniqueConstraint("retailer", "product_id", name="uq_online_offer"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    retailer: Mapped[str] = mapped_column(String(30))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), index=True)
    found: Mapped[bool] = mapped_column(Boolean, default=False)
    price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    regular_price: Mapped[Decimal | None] = mapped_column(Numeric(10, 2), nullable=True)
    is_promotion: Mapped[bool] = mapped_column(Boolean, default=False)
    url: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(String(255), nullable=True)
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class OnlineCatalogUrl(Base):
    """Pages produit listées dans les sitemaps des enseignes (fichiers publiés pour les robots)."""

    __tablename__ = "online_catalog_urls"
    __table_args__ = (UniqueConstraint("retailer", "url", name="uq_online_catalog_url"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    retailer: Mapped[str] = mapped_column(String(30), index=True)
    url: Mapped[str] = mapped_column(Text)
    slug: Mapped[str] = mapped_column(Text)  # mots de l'adresse, normalisés, pour la recherche
    ean: Mapped[str | None] = mapped_column(String(32), nullable=True, index=True)
    indexed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class OnlineRetailerState(Base):
    """État d'un site : bloqué ou non, dernier statut, dernière indexation."""

    __tablename__ = "online_retailer_state"

    retailer: Mapped[str] = mapped_column(String(30), primary_key=True)
    blocked_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_status: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sitemap_indexed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProductGroup(Base):
    """Produits équivalents d'une enseigne à l'autre (ex. « Thon, 3 × 140 g » :
    marque Intermarché, marque Carrefour, marque Auchan). Les marques distributeur
    n'ont pas le même code-barres : sans ce lien, impossible de comparer un panier."""

    __tablename__ = "product_groups"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(160), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ProductGroupMember(Base):
    __tablename__ = "product_group_members"
    __table_args__ = (UniqueConstraint("group_id", "product_id", name="uq_group_member"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("product_groups.id", ondelete="CASCADE"), index=True)
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id", ondelete="CASCADE"), index=True)
    added_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class ClientError(Base):
    """Erreur survenue dans l'app (navigateur ou téléphone), remontée automatiquement.

    Sert à voir les plantages qu'on ne peut pas reproduire soi-même. Aucune donnée
    personnelle : l'identifiant anonyme de l'appareil, l'écran, le message et la pile.
    """

    __tablename__ = "client_errors"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    user_id: Mapped[str | None] = mapped_column(String(100), nullable=True, index=True)
    platform: Mapped[str] = mapped_column(String(20))
    app_version: Mapped[str | None] = mapped_column(String(40), nullable=True)
    route: Mapped[str | None] = mapped_column(String(200), nullable=True)
    message: Mapped[str] = mapped_column(String(500))
    stack: Mapped[str | None] = mapped_column(Text, nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(300), nullable=True)
