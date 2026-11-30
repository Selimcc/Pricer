"""Utilisation hors de France : pays des magasins, monnaies jamais mélangées, messages en anglais."""
import ast
from pathlib import Path

from app.core import i18n
from app.models import PriceObservation, Store
from app.services import currencies, osm
from app.services.providers import open_prices
from app.services.quantity import unit_price_label
from tests.conftest import HOME

GENEVA = (46.2010, 6.1460)
GENEVA_NEAR = (46.2015, 6.1465)
ANNEMASSE = (46.1940, 6.2370)  # France, ~7 km de Genève


def near(point, **kw):
    return {"latitude": point[0], "longitude": point[1], **kw}


# --- Pays et monnaies ----------------------------------------------------

def test_currency_tables():
    assert currencies.for_country("FR") == "EUR" and currencies.for_country("ch") == "CHF"
    assert currencies.for_country("GB") == "GBP" and currencies.for_country("BG") == "EUR"
    assert currencies.for_country(None) == "EUR"  # magasins d'avant la 0.11, tous en France
    assert currencies.valid_country("fr") == "FR" and currencies.valid_country("EU") is None
    assert currencies.valid_currency("chf") == "CHF" and currencies.valid_currency("XYZ") is None
    assert unit_price_label("kg", "EUR") == "€/kg" and unit_price_label("l", "CHF") == "CHF/L"


SHOPS_AND_COUNTRIES = {
    "elements": [
        {"type": "node", "id": 1, "lat": 46.2010, "lon": 6.1460, "tags": {"shop": "supermarket", "name": "Migros"}},
        {"type": "way", "id": 2, "center": {"lat": 46.1940, "lon": 6.2370},
         "tags": {"shop": "supermarket", "name": "Carrefour"}},
        {"type": "node", "id": 3, "lat": 46.19, "lon": 6.20,
         "tags": {"shop": "convenience", "name": "Coop", "addr:country": "CH"}},
        {"type": "node", "id": 4, "lat": 46.19, "lon": 6.21, "tags": {"shop": "convenience", "name": "Sans pays"}},
        # Puis chaque pays suivi des magasins qu'il contient
        {"type": "area", "id": 3600051701, "tags": {"ISO3166-1": "CH", "admin_level": "2", "name": "Schweiz"}},
        {"type": "node", "id": 1},
        {"type": "area", "id": 3602202162, "tags": {"ISO3166-1": "FR", "admin_level": "2", "name": "France"}},
        {"type": "way", "id": 2},
        # Un territoire dans un pays : le plus précis l'emporte
        {"type": "area", "id": 3603412620, "tags": {"ISO3166-1:alpha2": "PF", "admin_level": "3"}},
        {"type": "way", "id": 2},
    ]
}


def test_each_store_gets_the_country_it_is_in():
    assert osm.shop_countries(SHOPS_AND_COUNTRIES) == {("node", 1): "CH", ("way", 2): "PF"}
    stores = {s["name"]: s for s in osm.parse_overpass(SHOPS_AND_COUNTRIES)}
    assert list(stores) == ["Migros", "Carrefour", "Coop", "Sans pays"]  # les zones ne sont pas des magasins
    assert stores["Migros"]["country"] == "CH" and stores["Carrefour"]["country"] == "PF"
    assert stores["Coop"]["country"] == "CH"  # addr:country quand Overpass ne l'a pas placé
    assert stores["Sans pays"]["country"] is None


def test_overpass_query_finds_countries_around_the_circle():
    query = osm._overpass_query(*GENEVA, 5)
    assert query.count("is_in(") == 17 and "foreach.countries" in query and "nwr.shops(area.c)" in query
    # Les points du cercle sont bien à 5 km du centre
    for lat, lon in osm._circle(*GENEVA, 5)[1:9]:
        assert 4.9 < osm.haversine_km(GENEVA[0], GENEVA[1], lat, lon) < 5.1


def test_reimport_sets_country_and_keeps_known_one(factory, db):
    store = factory.store("Migros", *GENEVA, osm_type="node", osm_id=1)
    assert store.country is None
    osm.upsert_osm_stores(db, osm.parse_overpass(SHOPS_AND_COUNTRIES))
    db.commit()
    db.refresh(store)
    assert store.country == "CH"
    # Un import sans pays (Overpass n'a rien renvoyé) n'efface pas celui qu'on connaît
    osm.upsert_osm_stores(db, osm.parse_overpass({"elements": SHOPS_AND_COUNTRIES["elements"][:1]}))
    db.commit()
    db.refresh(store)
    assert store.country == "CH"


def test_open_prices_fills_country_of_known_store(factory, db, monkeypatch):
    from app.core.config import settings
    from tests.test_external_sources import OPEN_PRICES_ITEM

    monkeypatch.setattr(settings, "enable_open_prices", True)
    loc = OPEN_PRICES_ITEM["location"]
    store = factory.store("Carrefour Express", loc["osm_lat"], loc["osm_lon"], osm_type="node", osm_id=loc["osm_id"])
    monkeypatch.setattr(open_prices.OpenPricesProvider, "fetch", lambda self, ean: [OPEN_PRICES_ITEM])
    assert open_prices.OpenPricesProvider().sync_product(db, factory.product()) == 1
    db.refresh(store)
    assert store.country == "FR"


def test_price_is_recorded_in_the_store_currency(client, factory, db):
    p = factory.product()
    geneva = factory.store("Migros", *GENEVA, country="CH")
    paris = factory.store("Carrefour", *HOME, country="FR")

    r = client.post("/observations", json={"ean": p.ean, "store_id": geneva.id, "price": "5.90", "user_id": "alice",
                                           **near(GENEVA_NEAR)}).json()
    assert r["currency"] == "CHF"
    r = client.post("/observations", json={"ean": p.ean, "store_id": paris.id, "price": "4.29", "user_id": "alice",
                                           **near(HOME)}).json()
    assert r["currency"] == "EUR"
    assert {o.currency for o in db.query(PriceObservation).all()} == {"CHF", "EUR"}

    detail = client.get(f"/stores/{geneva.id}", params=near(GENEVA)).json()
    assert detail["store"]["currency"] == "CHF" and detail["store"]["country"] == "CH"
    assert [x["currency"] for x in detail["prices"]] == ["CHF"]


def test_comparison_never_mixes_currencies(client, factory):
    p = factory.product()
    geneva = factory.store("Migros", *GENEVA, country="CH")
    annemasse = factory.store("Carrefour", *ANNEMASSE, country="FR")
    unknown = factory.store("Coop", GENEVA[0] + 0.001, GENEVA[1], country=None)
    factory.price(p, geneva, 5.90, currency="CHF")
    factory.price(p, annemasse, 3.99, currency="EUR")
    factory.price(p, unknown, 4.50, currency="EUR")

    data = client.get(f"/products/{p.ean}/comparison", params=near(GENEVA, radius_km=10)).json()
    assert data["currency"] == "CHF"
    assert [(r["store_id"], r["currency"]) for r in data["results"]] == [(geneva.id, "CHF")]
    assert data["results"][0]["unit_price_label"] == "CHF/kg"
    assert data["price_stats"]["median"] == 5.90

    # Côté français, la même zone compare en euros
    data = client.get(f"/products/{p.ean}/comparison", params=near(ANNEMASSE, radius_km=10)).json()
    assert data["currency"] == "EUR" and {r["currency"] for r in data["results"]} == {"EUR"}

    # Historique : dans la monnaie demandée, sinon celle de la plupart des relevés
    hist = client.get(f"/products/{p.ean}/history", params={"currency": "CHF"}).json()
    assert hist["currency"] == "CHF" and [pt["price"] for pt in hist["points"]] == [5.90]
    assert client.get(f"/products/{p.ean}/history").json()["currency"] == "EUR"
    assert client.get(f"/products/{p.ean}/history", params={"currency": "chf"}).status_code == 422


def test_outlier_check_uses_prices_in_the_same_currency(client, factory):
    p = factory.product()
    paris = factory.store("Carrefour", *HOME, country="FR")
    for user in ("a1", "a2", "a3"):
        factory.price(p, paris, 4.20, user_id=user, currency="EUR")
    tokyo = factory.store("Aeon", 35.6895, 139.6917, country="JP")
    r = client.post("/observations", json={"ean": p.ean, "store_id": tokyo.id, "price": "698", "user_id": "kenji",
                                           "latitude": 35.6896, "longitude": 139.6918}).json()
    assert r["currency"] == "JPY" and r["flagged"] is False  # 698 ¥ n'est pas un prix aberrant en euros


def test_shopping_list_totals_in_one_currency(client, factory):
    p = factory.product()
    geneva = factory.store("Migros", *GENEVA, country="CH")
    annemasse = factory.store("Carrefour", *ANNEMASSE, country="FR")
    factory.price(p, geneva, 5.90, currency="CHF")
    factory.price(p, annemasse, 3.99, currency="EUR")
    client.post("/users/u-geneve/list", json={"ean": p.ean})
    data = client.get("/users/u-geneve/list/comparison", params=near(GENEVA, radius_km=10)).json()
    assert data["currency"] == "CHF" and [s["store_id"] for s in data["stores"]] == [geneva.id]


# --- Langue des messages -------------------------------------------------

def test_language_from_header():
    assert i18n.language_from_header(None) == "fr"
    assert i18n.language_from_header("fr-FR,fr;q=0.9,en;q=0.8") == "fr"
    assert i18n.language_from_header("en-US,en;q=0.9") == "en"
    assert i18n.language_from_header("de-CH") == "en"  # ni français ni anglais : anglais


def test_messages_follow_accept_language(client, factory):
    r = client.get("/products/3017620422004")
    assert r.json()["detail"]["message"].startswith("Ce code-barres n'est pas valide")
    r = client.get("/products/3017620422004", headers={"Accept-Language": "en-GB"})
    assert r.json()["detail"]["message"].startswith("This barcode is not valid")

    p = factory.product()
    s = factory.store("Carrefour", *HOME)
    payload = {"ean": p.ean, "store_id": s.id, "price": "4.29", "user_id": "alice", "latitude": 48.8566,
               "longitude": 2.3522}
    assert "18,2 km" in client.post("/observations", json=payload).json()["detail"]["message"]
    english = client.post("/observations", json=payload, headers={"Accept-Language": "en"}).json()
    assert english["detail"]["message"] == "You are 18.2 km from this store. A price must be reported on site."
    # Une requête suivante sans en-tête revient au français
    assert "18,2 km" in client.post("/observations", json=payload).json()["detail"]["message"]


def test_access_key_message_in_english(client, monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "app_api_key", "secret-123")
    monkeypatch.setattr(settings, "vercel", True)
    r = client.get("/stats", headers={"Accept-Language": "en"})
    assert r.status_code == 401 and r.json()["detail"]["message"].startswith("Missing or invalid access key")


def test_amounts_follow_language():
    i18n.set_language("fr")
    assert i18n.amount(4.19, "EUR") == "4,19 €" and i18n.amount(5.9, "CHF") == "5,90 CHF"
    i18n.set_language("en")
    assert i18n.amount(4.19, "EUR") == "€4.19" and i18n.amount(5.9, "CHF") == "CHF 5.90"
    i18n.set_language("fr")


def _translatable_literals() -> set[str]:
    """Phrases passées à tr() ou api_error() et messages des erreurs de lecture des tickets."""
    found = set()
    for path in Path("app").rglob("*.py"):
        tree = ast.parse(path.read_text(), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", None) or getattr(node.func, "attr", None)
            if name == "tr" and node.args:
                arg = node.args[0]
            elif name == "api_error" and len(node.args) >= 3:
                arg = node.args[2]
            elif name in ("OcrUnavailable", "OcrFailed") and node.args:
                arg = node.args[0]
            else:
                continue
            candidates = [arg.body, arg.orelse] if isinstance(arg, ast.IfExp) else [arg]
            for c in candidates:
                if isinstance(c, ast.Constant) and isinstance(c.value, str):
                    found.add(c.value)
    return found


def test_every_message_has_an_english_translation():
    literals = _translatable_literals()
    assert len(literals) > 50
    missing = sorted(t for t in literals if t not in i18n.EN)
    assert not missing, missing
    # Les variables ({n}, {km}…) sont les mêmes dans les deux langues
    import string
    for fr, en in i18n.EN.items():
        names = lambda text: {f for _, f, _, _ in string.Formatter().parse(text) if f}  # noqa: E731
        assert names(fr) == names(en), fr


def test_stores_without_country_count_in_euros(factory):
    s = factory.store("Carrefour", *HOME)
    assert s.country is None and currencies.for_store(s) == "EUR"
    assert currencies.of_area([(s, 0.1)]) == "EUR"
    ch = Store(chain="Migros", name="Migros", latitude=GENEVA[0], longitude=GENEVA[1], country="CH")
    assert currencies.of_area([(s, 0.1), (ch, 0.5)]) == "CHF"  # le plus proche dont on connaît le pays
