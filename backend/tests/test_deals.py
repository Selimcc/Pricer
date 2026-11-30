"""Anti-gaspi (produits à date courte) et fiabilité des contributeurs."""
from datetime import datetime, timedelta, timezone

from app.models import ObservationVote
from app.services import reputation
from tests.conftest import HOME
from tests.test_api import FAR, NEAR, TOWN, obs_payload, q


def deal_payload(ean, store_id, price="1.75", regular="3.49", user="alice", **kw):
    return obs_payload(ean, store_id, price=price, user=user, is_promotion=True, promotion_type="clearance",
                       regular_price=regular, **kw)


def deals(client, **kw):
    r = client.get("/deals/nearby", params=q(**kw))
    assert r.status_code == 200, r.text
    return r.json()


def vote(client, observation_id, user, value):
    return client.post(f"/observations/{observation_id}/vote", json={"user_id": user, "vote": value})


def test_nearby_deals_list_short_dated_products_only(client, factory):
    nutella = factory.product()
    yaourt = factory.product(ean="3033490004743", name="Yaourt nature")
    store = factory.store("Carrefour City", *NEAR)
    r = client.post("/observations", json=deal_payload(nutella.ean, store.id))
    assert r.status_code == 200 and not r.json()["flagged"]
    assert "anti-gaspi" in r.json()["message"]
    client.post("/observations", json=obs_payload(yaourt.ean, store.id, price="1.99"))

    found = deals(client, user_id="bob")
    assert [d["product"] for d in found] == ["Nutella"]
    deal = found[0]
    assert deal["price"] == 1.75 and deal["regular_price"] == 3.49 and deal["discount_percent"] == 50
    assert deal["chain"] == "Carrefour City" and deal["distance_km"] < 0.5 and deal["gps_verified"]
    assert deal["is_mine"] is False and deal["my_vote"] is None and deal["confirmations"] == 0
    assert deal["contributor"]["level"] == "new"
    assert deal["expires_at"] > deal["observed_at"]
    assert deals(client, user_id="alice")[0]["is_mine"] is True
    assert [d["product"] for d in deals(client, ean=nutella.ean)] == ["Nutella"]
    assert deals(client, ean=yaourt.ean) == []


def test_deal_expires_unless_someone_confirms_it(client, factory, db):
    p = factory.product()
    s = factory.store("Intermarché", *NEAR)
    old = factory.price(p, s, 1.20, days_ago=2.5, is_promotion=True, promotion_type="clearance")
    assert deals(client) == []  # relevé il y a 60 h : trop vieux

    db.add(ObservationVote(observation_id=old.id, user_id="bob", vote=1,
                           created_at=datetime.now(timezone.utc) - timedelta(hours=1)))
    db.commit()
    found = deals(client)
    assert len(found) == 1 and found[0]["confirmations"] == 1  # « toujours là » il y a une heure


def test_deal_disappears_when_the_latest_report_says_it_is_gone(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    deal_id = client.post("/observations", json=deal_payload(p.ean, s.id)).json()["id"]

    assert vote(client, deal_id, "bob", -1).status_code == 200
    assert deals(client) == []
    assert vote(client, deal_id, "carol", 1).status_code == 200  # revu en rayon après coup
    assert [d["id"] for d in deals(client)] == [deal_id]


def test_author_can_close_their_own_deal_only(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    deal_id = client.post("/observations", json=deal_payload(p.ean, s.id)).json()["id"]
    assert vote(client, deal_id, "alice", 1).json()["detail"]["code"] == "own_observation"
    assert vote(client, deal_id, "alice", -1).status_code == 200  # « j'ai pris les derniers »
    assert deals(client) == []

    regular_id = client.post("/observations", json=obs_payload(p.ean, s.id, price="3.49")).json()["id"]
    assert vote(client, regular_id, "alice", -1).json()["detail"]["code"] == "own_observation"


def test_same_product_reported_twice_in_a_store_shows_once(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    client.post("/observations", json=deal_payload(p.ean, s.id, user="alice"))
    second = client.post("/observations", json=deal_payload(p.ean, s.id, price="1.50", user="bob")).json()["id"]
    found = deals(client)
    assert len(found) == 1 and found[0]["id"] == second


def test_deals_radius_and_store_page(client, factory):
    p = factory.product()
    near = factory.store("Carrefour City", *NEAR)
    town = factory.store("Lidl", *TOWN)
    far = factory.store("Monoprix", *FAR)
    for store, user in ((near, "alice"), (town, "bob"), (far, "carol")):
        factory.price(p, store, 1.5, user_id=user, is_promotion=True, promotion_type="clearance", regular_price=3)
    assert {d["chain"] for d in deals(client, radius_km=1)} == {"Carrefour City"}
    assert {d["chain"] for d in deals(client, radius_km=5)} == {"Carrefour City", "Lidl"}
    # Fiche d'un magasin : ses bons plans, même loin du point donné
    page = deals(client, store_id=far.id)
    assert [d["chain"] for d in page] == ["Monoprix"] and page[0]["distance_km"] > 10
    assert client.get("/deals/nearby", params=q(store_id=99999)).status_code == 404


def test_short_dated_prices_stay_out_of_shelf_prices(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    factory.price(p, s, 3.49, days_ago=1)
    factory.price(p, s, 1.20, days_ago=0.1, is_promotion=True, promotion_type="clearance", regular_price=3.49)

    comparison = client.get(f"/products/{p.ean}/comparison", params=q()).json()
    assert comparison["best_price"] == 3.49
    history = client.get(f"/products/{p.ean}/history").json()
    assert [pt["price"] for pt in history["points"]] == [3.49]
    feed = client.get("/observations/recent", params=q()).json()
    assert [o["price"] for o in feed] == [3.49]
    store_page = client.get(f"/stores/{s.id}", params=q()).json()
    assert [row["price"] for row in store_page["prices"]] == [3.49]


def test_big_short_dated_discount_is_not_flagged_but_checked(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    for days in (1, 2, 3):
        factory.price(p, s, 3.49, days_ago=days, user_id=f"u{days}")
    deal = client.post("/observations", json=deal_payload(p.ean, s.id, price="0.99", regular="3.49"))
    assert deal.status_code == 200 and deal.json()["flagged"] is False
    sale = client.post("/observations", json=obs_payload(p.ean, s.id, price="0.99", user="bob", is_promotion=True,
                                                          promotion_type="sale"))
    assert sale.json()["flagged"] is True  # une promo ordinaire à -70 % reste suspecte
    wrong = client.post("/observations", json=deal_payload(p.ean, s.id, price="0.99", regular="0.50", user="carol"))
    assert wrong.status_code == 400 and wrong.json()["detail"]["code"] == "regular_price_too_low"


def test_reliability_comes_from_what_others_confirmed(client, factory, db):
    s = factory.store("Carrefour", *HOME)

    def observation(user, ean, hours_ago=1):
        product = factory.product(ean=ean, name=f"Produit {ean}")
        return factory.price(product, s, 2.0, days_ago=hours_ago / 24, user_id=user)

    def add_vote(obs, voter, value, hours_after):
        db.add(ObservationVote(observation_id=obs.id, user_id=voter, vote=value,
                               created_at=obs.observed_at + timedelta(hours=hours_after)))
        db.commit()

    # alice : trois relevés confirmés par d'autres -> fiable
    for ean in ("3017620422003", "3274080005003", "3228857000166"):
        add_vote(observation("alice", ean, hours_ago=50), "bob", 1, hours_after=1)
    # dave : deux relevés contestés tout de suite par deux personnes -> contesté
    for ean in ("3033490004743", "3175680011480"):
        obs = observation("dave", ean, hours_ago=50)
        add_vote(obs, "bob", -1, hours_after=2)
        add_vote(obs, "carol", -1, hours_after=3)
    # erin : contestée trois jours plus tard (le prix a changé) -> pas sa faute
    late = observation("erin", "3045320094084", hours_ago=100)
    add_vote(late, "bob", -1, hours_after=72)
    add_vote(late, "carol", -1, hours_after=73)
    # frank : son propre vote ne compte pas
    own = observation("frank", "3168930010265")
    add_vote(own, "frank", 1, hours_after=0.5)

    badges = reputation.reliability(db, ["alice", "dave", "erin", "frank", "ghost"])
    assert badges["alice"]["level"] == "trusted" and badges["alice"]["label"] == "Contributeur fiable"
    assert badges["dave"]["level"] == "doubtful" and badges["dave"]["disputed"] == 2
    assert badges["erin"]["disputed"] == 0 and badges["erin"]["level"] == "new"
    assert badges["frank"]["confirmed"] == 0
    assert badges["ghost"] == {"level": "new", "label": "Nouveau contributeur", "confirmed": 0, "disputed": 0,
                               "observations": 0}

    profile = client.get("/users/alice/contributions").json()
    assert profile["reliability"]["level"] == "trusted" and profile["reliability"]["confirmed"] == 3
