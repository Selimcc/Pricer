"""Panier de la semaine : prix relevés sur les sites des enseignes, produits équivalents, comparaison."""
from datetime import date, timedelta

import pytest
from sqlalchemy import select

from app.core.config import settings
from app.models import OnlineOffer, PriceObservation, Product, ProductGroup, ProductGroupMember
from app.services import catalog
from tests.conftest import HOME

THON_INTER = "3250391111114"
THON_CARREF = "3560071111113"
LASAGNES = "3270160111114"


def payload(day: date | None = None, **kw):
    return {
        "date": (day or date.today()).isoformat(),
        "zone": {"latitude": HOME[0], "longitude": HOME[1], "radius_km": 10},
        "stores": {"intermarche": {"city": "Maisons-Laffitte"}},
        "lines": [{"line": "Thon, 3 × 140 g", "offers": [
            {"retailer": "intermarche", "ean": THON_INTER, "name": "Thon entier au naturel", "brand": "Pâturages",
             "quantity": "3 x 140 g", "price": 6.27, "url": "https://www.intermarche.com/produit/x"},
            {"retailer": "carrefour", "ean": THON_CARREF, "name": "Thon au naturel", "brand": "Carrefour",
             "quantity": "3 x 140 g", "price": "5,37", "regular_price": 5.99},
            {"retailer": "auchan", "name": "Thon sans code", "price": 6.63},
        ]}],
        **kw,
    }


@pytest.fixture(autouse=True)
def offline_catalog(monkeypatch):
    monkeypatch.setattr(catalog, "lookup_ean", lambda ean: None)


def test_import_creates_prices_products_and_group(client, db, factory):
    inter = factory.store("Intermarché Super")
    factory.store("Intermarché Contact", city="Sartrouville", lat=HOME[0] + 0.01)
    market = factory.store("Carrefour Market", lat=HOME[0] + 0.005)
    factory.store("Carrefour City", lat=HOME[0] + 0.006)

    stats = client.post("/imports/basket", json=payload()).json()
    assert stats["offers"] == 2 and stats["new_products"] == 2 and stats["prices_in_stores"] == 2
    assert stats["skipped"] == ["Thon, 3 × 140 g · auchan : code-barres absent ou invalide"]
    assert stats["visible_in_app"] is True

    obs = {o.store_id: o for o in db.scalars(select(PriceObservation))}
    # Magasin choisi pour Intermarché ; pas les formats de proximité pour le prix de carrefour.fr
    assert set(obs) == {inter.id, market.id}
    assert obs[market.id].source == "online" and obs[market.id].user_id == "online:carrefour"
    assert obs[market.id].is_promotion and str(obs[market.id].regular_price) == "5.99"
    assert obs[market.id].currency == "EUR"
    created = db.scalar(select(Product).where(Product.ean == THON_INTER))
    assert (created.name, created.brand, created.source) == ("Thon entier au naturel", "Pâturages", "basket")
    assert float(created.quantity_value) == 420 and created.quantity_unit == "g"
    assert db.scalar(select(ProductGroup)).name == "Thon, 3 × 140 g"
    assert len(db.scalars(select(ProductGroupMember)).all()) == 2

    # Le même panier renvoyé le même jour ne crée pas de doublon ; la semaine suivante, un nouveau relevé
    again = client.post("/imports/basket", json=payload()).json()
    assert again["prices_in_stores"] == 0 and len(db.scalars(select(OnlineOffer)).all()) == 2
    later = client.post("/imports/basket", json=payload(date.today() + timedelta(days=7))).json()
    assert later["prices_in_stores"] == 2 and later["new_products"] == 0


def test_imported_prices_are_compared_with_the_site_name(client, factory):
    factory.store("Intermarché Super")
    factory.store("Carrefour Market", lat=HOME[0] + 0.005)
    client.post("/imports/basket", json=payload())
    params = {"latitude": HOME[0], "longitude": HOME[1]}
    body = client.get(f"/products/{THON_INTER}/comparison", params=params).json()
    assert [(r["chain"], r["source_label"]) for r in body["results"]] == [("Intermarché Super", "Prix intermarche.com")]
    eq = body["equivalents"]
    assert len(eq) == 1 and eq[0]["product"]["ean"] == THON_CARREF and eq[0]["price"] == 5.37
    assert eq[0]["group"] == "Thon, 3 × 140 g" and eq[0]["source_label"] == "Prix carrefour.fr"
    english = client.get(f"/products/{THON_INTER}/comparison", params=params, headers={"Accept-Language": "en"}).json()
    assert english["results"][0]["source_label"] == "intermarche.com price"


def test_site_price_goes_to_the_nearest_store_of_the_chain_only(client, db, factory):
    factory.store("Intermarché Super")
    near = factory.store("Carrefour Market", lat=HOME[0] + 0.005)
    factory.store("Carrefour Market", lat=HOME[0] + 0.03)   # plus loin : ses prix peuvent différer
    factory.store("Carrefour", lat=HOME[0] - 0.04)          # hyper, encore plus loin
    stats = client.post("/imports/basket", json=payload()).json()
    assert stats["prices_in_stores"] == 2
    carrefour = [o for o in db.scalars(select(PriceObservation)) if o.user_id == "online:carrefour"]
    assert [o.store_id for o in carrefour] == [near.id]


def test_city_hint_picks_the_nearest_store_in_that_city(client, db, factory):
    factory.store("Intermarché Super", city="Sartrouville", lat=HOME[0] + 0.001)  # plus proche, autre ville
    mine = factory.store("Intermarché Super", lat=HOME[0] + 0.004)
    factory.store("Intermarché Express", lat=HOME[0] + 0.008)                      # même ville, plus loin
    client.post("/imports/basket", json=payload())
    inter = [o for o in db.scalars(select(PriceObservation)) if o.user_id == "online:intermarche"]
    assert [o.store_id for o in inter] == [mine.id]


def test_national_price_goes_to_every_store_of_the_chain(client, db, factory):
    a = factory.store("Picard", lat=HOME[0] + 0.002)
    b = factory.store("Picard", lat=HOME[0] - 0.02)
    factory.store("Picard", lat=HOME[0] + 0.5)  # ~55 km : hors zone
    body = {**payload(), "lines": [{"line": "Lasagnes bolognaise 1 kg", "offers": [
        {"retailer": "picard", "ean": LASAGNES, "name": "Lasagnes bolognaise", "brand": "Picard",
         "quantity": "1 kg", "price": 6.99}]}]}
    stats = client.post("/imports/basket", json=body).json()
    assert stats["prices_in_stores"] == 2
    assert {o.store_id for o in db.scalars(select(PriceObservation))} == {a.id, b.id}


def test_list_comparison_uses_equivalents(client, factory):
    factory.store("Intermarché Super")
    market = factory.store("Carrefour Market", lat=HOME[0] + 0.005)
    client.post("/imports/basket", json=payload())
    client.post("/users/selim-device-1/list", json={"ean": THON_INTER, "quantity": 2})
    body = client.get("/users/selim-device-1/list/comparison",
                      params={"latitude": HOME[0], "longitude": HOME[1]}).json()
    by_chain = {s["chain"]: s for s in body["stores"]}
    assert by_chain["Carrefour Market"]["known_total"] == 10.74  # 2 × 5,37 : thon Carrefour à la place
    assert by_chain["Carrefour Market"]["substituted"][0]["with"]["ean"] == THON_CARREF
    assert by_chain["Intermarché Super"]["known_total"] == 12.54 and not by_chain["Intermarché Super"]["substituted"]
    assert body["stores"][0]["store_id"] == market.id


def test_site_prices_can_be_hidden(client, factory, monkeypatch):
    monkeypatch.setattr(settings, "show_online_prices", False)
    factory.store("Intermarché Super")
    stats = client.post("/imports/basket", json=payload()).json()
    assert stats["visible_in_app"] is False and stats["prices_in_stores"] == 1
    body = client.get(f"/products/{THON_INTER}/comparison", params={"latitude": HOME[0], "longitude": HOME[1]}).json()
    assert body["results"] == []


def test_site_prices_stay_out_of_the_activity_feed(client, factory):
    factory.store("Intermarché Super")
    client.post("/imports/basket", json=payload())
    assert client.get("/observations/recent", params={"latitude": HOME[0], "longitude": HOME[1]}).json() == []


def test_invalid_payloads(client, factory):
    assert client.post("/imports/basket", json={"lines": []}).json()["detail"]["code"] == "invalid_basket"
    no_zone = client.post("/imports/basket", json={"lines": [{"line": "x", "offers": []}]})
    assert no_zone.status_code == 422 and "zone" in no_zone.json()["detail"]["message"]
    too_many = {**payload(), "lines": [{"line": f"l{i}", "offers": []} for i in range(81)]}
    assert client.post("/imports/basket", json=too_many).status_code == 422
    # Aucun magasin de l'enseigne autour : dit, sans erreur
    stats = client.post("/imports/basket", json=payload()).json()
    assert stats["prices_in_stores"] == 0
    assert "intermarche.com : aucun magasin de l'enseigne à moins de 10 km" in stats["skipped"]


def test_watchlist_rotates_through_the_whole_list(client, factory):
    factory.store("Intermarché Super")
    factory.product()
    client.post("/imports/basket", json=payload())  # thon Intermarché relevé aujourd'hui
    for ean in ("3017620422003", THON_INTER):
        client.post("/users/selim-device-1/list", json={"ean": ean})
    client.post("/users/someone-else/list", json={"ean": LASAGNES})  # liste d'un autre appareil
    rows = client.get("/imports/watchlist", params={"user_id": "selim-device-1"}).json()
    # Jamais relevé d'abord, puis le plus ancien ; jamais la liste des autres
    assert [r["ean"] for r in rows] == ["3017620422003", THON_INTER]
    assert rows[0]["last_checked_at"] is None and rows[1]["line"] == "Thon, 3 × 140 g"
    one = client.get("/imports/watchlist", params={"user_id": "selim-device-1", "limit": 1}).json()
    assert [r["ean"] for r in one] == ["3017620422003"]
    assert client.get("/imports/watchlist").status_code == 422  # appareil obligatoire
