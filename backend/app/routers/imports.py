"""Prix envoyés par la tâche « panier de la semaine » (voir app/services/basket_import.py).

La tâche passe par la page https://<app>/import de l'app web, qui appelle ces routes avec la clé
d'accès déjà enregistrée dans le navigateur : la tâche ne manipule jamais la clé.
"""
from fastapi import APIRouter, Body, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import settings
from app.db import get_db
from app.models import OnlineOffer, Product, ProductGroup, ProductGroupMember, ShoppingListItem
from app.routers.deps import api_error
from app.schemas.schemas import USER_ID_PATTERN
from app.services.basket_import import BasketImportError, import_basket

router = APIRouter(prefix="/imports", tags=["Imports"])

WATCHLIST_PER_WEEK = 40


@router.post("/basket")
def post_basket(payload: dict = Body(...), db: Session = Depends(get_db)):
    """Prix relevés sur les sites des enseignes pendant les courses de la semaine, et produits équivalents."""
    try:
        stats = import_basket(db, payload)
    except BasketImportError as exc:
        raise api_error(422, "invalid_basket", str(exc)) from exc
    stats["visible_in_app"] = settings.show_online_prices
    return stats


@router.get("/watchlist")
def watchlist(
    user_id: str = Query(..., pattern=USER_ID_PATTERN),
    limit: int = Query(WATCHLIST_PER_WEEK, ge=1, le=200),
    db: Session = Depends(get_db),
):
    """Produits de la liste de courses de `user_id` (l'appareil qui ouvre la page d'import) à relever aussi
    sur les sites, par rotation : les jamais relevés, puis les plus anciennement relevés d'abord,
    `limit` par passage. Jamais les listes des autres."""
    last_check = (select(OnlineOffer.product_id, func.max(OnlineOffer.checked_at).label("at"))
                  .group_by(OnlineOffer.product_id).subquery())
    on_list = select(ShoppingListItem.product_id).where(ShoppingListItem.user_id == user_id,
                                                        ShoppingListItem.checked.is_(False))
    rows = db.execute(
        select(Product, last_check.c.at)
        .where(Product.id.in_(on_list))
        .outerjoin(last_check, last_check.c.product_id == Product.id)
        .order_by(last_check.c.at.asc().nulls_first(), Product.id)
        .limit(limit)
    ).all()
    ids = [p.id for p, _ in rows]
    groups = dict(db.execute(
        select(ProductGroupMember.product_id, ProductGroup.name)
        .join(ProductGroup, ProductGroup.id == ProductGroupMember.group_id)
        .where(ProductGroupMember.product_id.in_(ids))
    ).tuples().all()) if ids else {}
    return [{"ean": p.ean, "name": p.name, "brand": p.brand, "quantity": p.quantity, "line": groups.get(p.id),
             "last_checked_at": at} for p, at in rows]
