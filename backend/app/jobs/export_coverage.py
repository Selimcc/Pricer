"""Export de diagnostic, en lecture seule : magasins, prix récents et produits.

Sert à mesurer la couverture des prix (quelles enseignes ont des prix, où, pour quels produits).
Rien de personnel n'est exporté : ni identifiant d'utilisateur, ni position GPS des contributeurs.

    python -m app.jobs.export_coverage /tmp/export.json.gz --days 365
"""
import argparse
import gzip
import json

from sqlalchemy import text

from app.db import SessionLocal


def main() -> None:
    parser = argparse.ArgumentParser(description="Exporte magasins, prix récents et produits (lecture seule).")
    parser.add_argument("out", help="fichier .json.gz à écrire")
    parser.add_argument("--days", type=int, default=365, help="ancienneté max des prix exportés")
    args = parser.parse_args()

    db = SessionLocal()
    try:
        db.execute(text("SET TRANSACTION READ ONLY"))
        observations = db.execute(text("""
            SELECT product_id, store_id, price::float AS price, is_promotion, promotion_type, source,
                   to_char(observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, flagged
            FROM price_observations
            WHERE observed_at >= now() - make_interval(days => :days) AND source <> 'online'
        """), {"days": args.days}).mappings().all()
        product_ids = sorted({o["product_id"] for o in observations})
        products = db.execute(text(
            "SELECT id, ean, name, brand, quantity, source FROM products WHERE id = ANY(:ids)"
        ), {"ids": product_ids}).mappings().all()
        stores = db.execute(text(
            "SELECT id, chain, name, city, postcode, latitude, longitude, source, shop_type FROM stores"
        )).mappings().all()
        by_source = db.execute(text(
            "SELECT source, count(*) AS n, max(observed_at)::date::text AS last FROM price_observations GROUP BY source"
        )).mappings().all()
        totals = {t: db.scalar(text(f"SELECT count(*) FROM {t}"))
                  for t in ("stores", "products", "price_observations", "receipts", "product_groups")}
    finally:
        db.rollback()
        db.close()

    data = {
        "days": args.days,
        "totals": totals,
        "by_source": [dict(r) for r in by_source],
        "stores": [dict(r) for r in stores],
        "products": [dict(r) for r in products],
        "observations": [dict(r) for r in observations],
    }
    with gzip.open(args.out, "wt", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, default=str)
    print(f"[export] {len(observations)} prix, {len(products)} produits, {len(stores)} magasins", flush=True)


if __name__ == "__main__":
    main()
