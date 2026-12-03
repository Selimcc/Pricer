"""Couverture des prix autour d'un point, en lecture seule : statistiques agrégées seulement.

Combien d'enseignes ont des prix récents (fenêtre de la comparaison) à 10 et 50 km, et pour combien
de produits une comparaison entre enseignes est possible.

    python -m app.jobs.coverage --lat 48.9470 --lon 2.1450
"""
import argparse

from sqlalchemy import text

from app.core.config import settings
from app.db import SessionLocal

BASE = """
WITH here AS (SELECT geography(ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)) AS g),
st AS (
    SELECT s.id, s.chain, lower(s.chain) AS ck,
           ST_Distance(geography(ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)), here.g) / 1000 AS km
    FROM stores s, here
),
obs AS (
    SELECT o.product_id, o.store_id, st.chain, st.ck, st.km, o.observed_at, o.source
    FROM price_observations o JOIN st ON st.id = o.store_id
    WHERE o.observed_at >= now() - make_interval(days => :days) AND o.source <> 'online'
      AND (o.promotion_type IS NULL OR o.promotion_type <> 'clearance')
)
"""

KEYWORDS = ["lasagne", "pizza", "plat cuisin", "hachis", "thon", "fromage blanc", "skyr", "flocons d'avoine",
            "riz basmati", "beurre de cacahu", "oeufs", "lait demi", "emmental", "wrap", "poulet", "steak hach",
            "haricots verts", "petits pois", "penne", "coca-cola", "nutella", "president"]


def main() -> None:
    parser = argparse.ArgumentParser(description="Statistiques de couverture des prix autour d'un point.")
    parser.add_argument("--lat", type=float, required=True)
    parser.add_argument("--lon", type=float, required=True)
    parser.add_argument("--days", type=int, default=settings.price_max_age_days)
    args = parser.parse_args()
    params = {"lat": args.lat, "lon": args.lon, "days": args.days}

    db = SessionLocal()
    try:
        db.execute(text("SET TRANSACTION READ ONLY"))

        def rows(sql: str, **extra):
            return db.execute(text(BASE + sql), {**params, **extra}).all()

        print(f"[coverage] prix de moins de {args.days} jours, hors prix en ligne et dates courtes", flush=True)
        for (source, n) in rows("SELECT source, count(*) FROM obs GROUP BY source ORDER BY 2 DESC"):
            print(f"[coverage] source {source} : {n} prix", flush=True)

        for radius in (5, 10, 20, 50):
            stores_all = rows("SELECT count(*) FROM st WHERE km <= :r", r=radius)[0][0]
            (stores_priced, products, chains, n) = rows(
                "SELECT count(DISTINCT store_id), count(DISTINCT product_id), count(DISTINCT ck), count(*) "
                "FROM obs WHERE km <= :r", r=radius)[0]
            multi = rows("SELECT count(*) FROM (SELECT product_id FROM obs WHERE km <= :r GROUP BY product_id "
                         "HAVING count(DISTINCT ck) >= 2) t", r=radius)[0][0]
            print(f"[coverage] {radius} km : {stores_all} magasins connus, {stores_priced} avec des prix, "
                  f"{chains} enseignes, {products} produits, {n} prix ; {multi} produits dans 2 enseignes ou plus",
                  flush=True)

        print("[coverage] enseignes à 10 km (magasins connus / avec prix / produits / dernier relevé) :", flush=True)
        known = dict(rows("SELECT chain, count(*) FROM st WHERE km <= 10 GROUP BY chain"))
        priced = {c: (s, p, last) for c, s, p, last in rows(
            "SELECT chain, count(DISTINCT store_id), count(DISTINCT product_id), max(observed_at)::date "
            "FROM obs WHERE km <= 10 GROUP BY chain")}
        for chain in sorted(known, key=lambda c: (-(priced.get(c, (0, 0, None))[1]), -known[c]))[:25]:
            s, p, last = priced.get(chain, (0, 0, None))
            print(f"[coverage]   {chain} : {known[chain]} / {s} / {p} / {last or '-'}", flush=True)

        print("[coverage] enseignes à 50 km avec le plus de produits (magasins avec prix / produits) :", flush=True)
        for chain, s, p in rows("SELECT chain, count(DISTINCT store_id), count(DISTINCT product_id) FROM obs "
                                "WHERE km <= 50 GROUP BY chain ORDER BY 3 DESC LIMIT 20"):
            print(f"[coverage]   {chain} : {s} / {p}", flush=True)

        # Ce que la section « Les autres enseignes » ajoute : produits avec un prix à 10 km et au moins
        # une autre enseigne, absente à 10 km, qui a un prix à 50 km.
        (near, added) = rows("""
            , near AS (SELECT product_id, array_agg(DISTINCT ck) AS cks FROM obs WHERE km <= 10 GROUP BY product_id)
            SELECT count(*), count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM obs o WHERE o.product_id = near.product_id AND o.km <= 50 AND NOT (o.ck = ANY(near.cks))))
            FROM near""")[0]
        print(f"[coverage] produits avec un prix à 10 km : {near} ; dont avec une autre enseigne à 50 km : {added}",
              flush=True)

        print("[coverage] mots-clés (produits avec prix à 50 km / dont dans 2 enseignes ou plus) :", flush=True)
        for word in KEYWORDS:
            (with_price, multi) = rows("""
                , m AS (SELECT obs.product_id, count(DISTINCT obs.ck) AS c FROM obs JOIN products p ON p.id = obs.product_id
                        WHERE obs.km <= 50 AND (p.name ILIKE :w OR p.brand ILIKE :w) GROUP BY obs.product_id)
                SELECT count(*), count(*) FILTER (WHERE c >= 2) FROM m""", w=f"%{word}%")[0]
            print(f"[coverage]   {word} : {with_price} / {multi}", flush=True)
    finally:
        db.rollback()
        db.close()


if __name__ == "__main__":
    main()
