"""Magasins réels depuis OpenStreetMap (API Overpass, gratuite).

Import « paresseux » : la première fois qu'un utilisateur cherche autour
d'un point, on récupère les supermarchés de la zone et on les garde en
base. Les recherches suivantes dans la même zone ne rappellent pas Overpass.
Données © contributeurs OpenStreetMap, licence ODbL.
"""
import math
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.core.config import settings
from app.models import OsmImportArea, Store
from app.services import currencies
from app.services.scoring import haversine_km

SHOP_TYPES = ("supermarket", "convenience", "wholesale")
MIN_IMPORT_RADIUS_KM = 3.0
MAX_IMPORT_RADIUS_KM = 10.0
_FAILURE_BACKOFF_S = 300
_last_failure: dict[tuple[float, float], float] = {}
_SERVER_PENALTY_S = 600
_server_failed_at: dict[str, float] = {}


def _circle(latitude: float, longitude: float, radius_km: float) -> list[tuple[float, float]]:
    """Centre et 16 points du cercle de recherche (8 au bord, 8 à mi-rayon)."""
    points = [(latitude, longitude)]
    for fraction in (1.0, 0.5):
        for bearing in range(0, 360, 45):
            rad = math.radians(bearing)
            d = radius_km * fraction
            points.append((latitude + d / 111.32 * math.cos(rad),
                           longitude + d / (111.32 * max(math.cos(math.radians(latitude)), 0.01)) * math.sin(rad)))
    return points


def _countries_query(latitude: float, longitude: float, radius_km: float) -> str:
    """Pays de chacun des magasins de l'ensemble .shops.

    Les pays présents sont ceux des points du cercle de recherche ; Overpass renvoie ensuite chaque
    pays suivi des magasins qui sont dedans. Près d'une frontière (Genève, Bâle…), chaque magasin a
    donc son propre pays, et sa monnaie.
    """
    zones = "".join(f"is_in({lat:.5f},{lon:.5f});" for lat, lon in _circle(latitude, longitude, radius_km))
    return (
        f"({zones})->.zones;"
        'area.zones["ISO3166-1"]->.countries;'
        "foreach.countries->.c(.c out tags;nwr.shops(area.c);out ids;);"
    )


def _overpass_query(latitude: float, longitude: float, radius_km: float) -> str:
    shops = "|".join(SHOP_TYPES)
    r = int(radius_km * 1000)
    return (
        "[out:json][timeout:25];"
        f'nwr["shop"~"^({shops})$"](around:{r},{latitude},{longitude})->.shops;'
        ".shops out center tags;"
        + _countries_query(latitude, longitude, radius_km)
    )


def _int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def shop_countries(payload: dict) -> dict[tuple[str, int], str]:
    """Pays de chaque magasin (type, id) d'après la réponse d'Overpass.

    Après les magasins viennent les pays, chacun suivi des magasins qu'il contient. Un magasin
    dans deux zones (un pays et l'un de ses territoires, comme la Polynésie française) prend la
    plus précise, celle du niveau administratif le plus élevé.
    """
    best: dict[tuple[str, int], tuple[int, str]] = {}
    current: tuple[int, str] | None = None
    seen_area = False
    for el in payload.get("elements", []):
        if el.get("type") == "area":
            seen_area = True
            tags = el.get("tags") or {}
            code = currencies.valid_country(tags.get("ISO3166-1:alpha2") or tags.get("ISO3166-1"))
            current = (_int(tags.get("admin_level"), 2), code) if code else None
        elif seen_area and current and "id" in el:
            key = (el.get("type"), int(el["id"]))
            if key not in best or current[0] > best[key][0]:
                best[key] = current
    return {key: code for key, (_, code) in best.items()}


def parse_overpass(payload: dict) -> list[dict]:
    countries = shop_countries(payload)
    stores = []
    for el in payload.get("elements", []):
        if el.get("type") == "area":
            break  # la suite : les pays des magasins
        tags = el.get("tags") or {}
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        name = tags.get("name") or tags.get("brand")
        if lat is None or lon is None or not name:
            continue
        street = " ".join(x for x in (tags.get("addr:housenumber"), tags.get("addr:street")) if x)
        stores.append({
            "osm_type": el.get("type"),
            "osm_id": int(el["id"]),
            "name": name[:255],
            "chain": (tags.get("brand") or name)[:100],
            "address": street[:500] or None,
            "city": (tags.get("addr:city") or None),
            "postcode": (tags.get("addr:postcode") or None),
            "latitude": float(lat),
            "longitude": float(lon),
            "shop_type": tags.get("shop"),
            "source": "osm",
            "country": (countries.get((el.get("type"), int(el["id"])))
                        or currencies.valid_country(tags.get("addr:country"))),
        })
    return stores


def upsert_osm_stores(db: Session, stores: list[dict]) -> int:
    # Une même ligne deux fois dans un ON CONFLICT ferait échouer la requête
    stores = list({(s["osm_type"], s["osm_id"]): s for s in stores}.values())
    if not stores:
        return 0
    stmt = insert(Store).values(stores)
    stmt = stmt.on_conflict_do_update(
        constraint="uq_stores_osm",
        set_={
            "name": stmt.excluded.name,
            "chain": stmt.excluded.chain,
            "address": stmt.excluded.address,
            "city": stmt.excluded.city,
            "postcode": stmt.excluded.postcode,
            "latitude": stmt.excluded.latitude,
            "longitude": stmt.excluded.longitude,
            "shop_type": stmt.excluded.shop_type,
            "country": func.coalesce(stmt.excluded.country, Store.country),
        },
    )
    db.execute(stmt)
    return len(stores)


def get_or_create_osm_store(db: Session, data: dict) -> Store:
    store = db.scalar(select(Store).where(Store.osm_type == data["osm_type"], Store.osm_id == data["osm_id"]))
    if store:
        if store.country is None and data.get("country"):
            store.country = data["country"]  # magasin importé avant la 0.11
        return store
    upsert_osm_stores(db, [data])
    return db.scalar(select(Store).where(Store.osm_type == data["osm_type"], Store.osm_id == data["osm_id"]))


def _servers() -> list[str]:
    """Ordre configuré, mais un serveur qui vient d'échouer passe en dernier pendant 10 minutes."""
    now = time.monotonic()
    return sorted(settings.overpass_endpoints,
                  key=lambda url: now - _server_failed_at.get(url, -1e9) < _SERVER_PENALTY_S)


def fetch_overpass(latitude: float, longitude: float, radius_km: float) -> list[dict] | None:
    """Premier serveur Overpass qui répond (les serveurs publics sont souvent saturés ou bloquent).

    Délais courts : l'app abandonne une requête au bout de 30 s, import compris.
    """
    query = _overpass_query(latitude, longitude, radius_km)
    for url in _servers():
        try:
            response = httpx.post(
                url,
                data={"data": query},
                headers={"User-Agent": settings.http_user_agent},
                timeout=httpx.Timeout(12.0, connect=4.0),  # un serveur qui bloque ne répond pas du tout
            )
            response.raise_for_status()
            stores = parse_overpass(response.json())
        except Exception as exc:  # réseau, quota Overpass, JSON invalide…
            _server_failed_at[url] = time.monotonic()
            print(f"[osm] {urlsplit(url).hostname} : import impossible ({exc!r})")
            continue
        _server_failed_at.pop(url, None)
        return stores
    return None


def area_is_covered(db: Session, latitude: float, longitude: float, radius_km: float) -> bool:
    since = datetime.now(timezone.utc) - timedelta(days=settings.osm_area_refresh_days)
    areas = db.scalars(select(OsmImportArea).where(OsmImportArea.imported_at >= since)).all()
    for area in areas:
        d = haversine_km(latitude, longitude, area.latitude, area.longitude)
        if d is not None and d + radius_km <= area.radius_km + 0.01:
            return True
    return False


def ensure_area_imported(db: Session, latitude: float, longitude: float, radius_km: float) -> int | None:
    """Importe les magasins OSM autour du point si la zone n'est pas déjà connue.

    Retourne le nombre de magasins importés, 0 si la zone était déjà couverte,
    None si l'import a échoué (l'application continue avec ce qu'elle a).
    """
    if not settings.enable_osm_import:
        return 0
    radius = min(max(radius_km, MIN_IMPORT_RADIUS_KM), MAX_IMPORT_RADIUS_KM)
    if area_is_covered(db, latitude, longitude, min(radius_km, MAX_IMPORT_RADIUS_KM)):
        return 0

    key = (round(latitude, 2), round(longitude, 2))
    if time.monotonic() - _last_failure.get(key, -1e9) < _FAILURE_BACKOFF_S:
        return None

    stores = fetch_overpass(latitude, longitude, radius)
    if stores is None:
        _last_failure[key] = time.monotonic()
        return None

    count = upsert_osm_stores(db, stores)
    db.add(OsmImportArea(latitude=latitude, longitude=longitude, radius_km=radius, store_count=count))
    db.commit()
    return count
