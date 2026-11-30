"""Relevés faits sans réseau puis envoyés par l'app, et erreurs remontées par l'app."""
from datetime import datetime, timedelta, timezone

from app.core.config import settings
from app.jobs import cleanup
from app.models import ClientError, PriceObservation
from tests.test_api import NEAR, obs_payload


def iso(dt: datetime) -> str:
    return dt.isoformat()


# --- Relevés hors ligne ---------------------------------------------------------------

def test_offline_observation_keeps_the_time_it_was_taken(client, factory, db):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    taken = datetime.now(timezone.utc) - timedelta(hours=2)
    r = client.post("/observations", json={**obs_payload(p.ean, s.id), "observed_at": iso(taken), "client_ref": "ref-abc-123"})
    assert r.status_code == 200 and r.json()["status"] == "created"
    obs = db.get(PriceObservation, r.json()["id"])
    assert abs((obs.observed_at - taken).total_seconds()) < 1
    assert obs.created_at > obs.observed_at  # reçu maintenant, relevé il y a deux heures


def test_replayed_offline_observation_is_not_duplicated(client, factory, db):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    body = {**obs_payload(p.ean, s.id), "client_ref": "ref-replay-0001"}
    first = client.post("/observations", json=body).json()
    again = client.post("/observations", json=body).json()
    assert again["status"] == "duplicate" and again["id"] == first["id"]
    assert db.query(PriceObservation).count() == 1


def test_offline_observation_time_is_checked(client, factory):
    p = factory.product()
    s = factory.store("Carrefour", *NEAR)
    now = datetime.now(timezone.utc)
    old = client.post("/observations", json={**obs_payload(p.ean, s.id), "observed_at": iso(now - timedelta(days=4))})
    assert old.status_code == 400 and old.json()["detail"]["code"] == "too_old"
    future = client.post("/observations", json={**obs_payload(p.ean, s.id), "observed_at": iso(now + timedelta(hours=1))})
    assert future.status_code == 400 and future.json()["detail"]["code"] == "invalid_date"
    naive = client.post("/observations", json={**obs_payload(p.ean, s.id), "observed_at": "2020-01-01T10:00:00"})
    assert naive.status_code == 400  # sans fuseau : lu en UTC, donc trop ancien
    bad_ref = client.post("/observations", json={**obs_payload(p.ean, s.id), "client_ref": "x"})
    assert bad_ref.status_code == 422


def test_rate_limit_counts_offline_observations_when_they_arrive(client, factory, monkeypatch):
    """Un relevé daté d'hier compte quand même dans la limite de l'heure où il arrive."""
    monkeypatch.setattr(settings, "max_contributions_per_hour", 2)
    s = factory.store("Carrefour", *NEAR)
    yesterday = datetime.now(timezone.utc) - timedelta(hours=20)
    codes = []
    for i, ean in enumerate(["3017620422003", "3274080005003", "3228857000166"]):
        factory.product(ean=ean, name=f"Produit {i}")
        r = client.post("/observations", json={**obs_payload(ean, s.id), "observed_at": iso(yesterday)})
        codes.append(r.status_code)
    assert codes == [200, 200, 429]


# --- Erreurs de l'app ------------------------------------------------------------------

def test_client_errors_are_stored_cut_and_listed(client, db):
    r = client.post("/client-errors", headers={"User-Agent": "Mozilla/5.0 (iPhone) Safari"}, json={
        "message": "TypeError: undefined is not an object " + "x" * 900,
        "stack": "at ProductScreen\n" * 1000,
        "route": "product/3017620422003",
        "platform": "web",
        "app_version": "0.9.0",
        "user_id": "u-test-1",
    })
    assert r.status_code == 202 and r.json() == {"stored": True}
    saved = db.query(ClientError).one()
    assert len(saved.message) == 500 and len(saved.stack) == 4000
    assert saved.user_agent.startswith("Mozilla/5.0 (iPhone)") and saved.route == "product/3017620422003"

    listed = client.get("/client-errors?limit=5").json()
    assert listed[0]["platform"] == "web" and listed[0]["app_version"] == "0.9.0"


def test_client_errors_are_limited_per_device(client, monkeypatch):
    monkeypatch.setattr(settings, "max_client_errors_per_hour", 2)
    body = {"message": "boom", "platform": "ios", "user_id": "u-flood-1"}
    stored = [client.post("/client-errors", json=body).json()["stored"] for _ in range(3)]
    assert stored == [True, True, False]
    assert client.post("/client-errors", json={**body, "platform": "windows"}).status_code == 422


def test_old_client_errors_are_purged(db):
    db.add_all([
        ClientError(platform="web", message="ancienne", created_at=datetime.now(timezone.utc) - timedelta(days=40)),
        ClientError(platform="web", message="récente"),
    ])
    db.commit()
    assert cleanup.run() == 1
    db.expire_all()
    assert [e.message for e in db.query(ClientError).all()] == ["récente"]
