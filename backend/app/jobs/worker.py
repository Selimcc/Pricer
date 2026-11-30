"""Tournée de nuit : import Open Prices de la zone, fiches produits complétées (300 par nuit), ménage.

Deux façons de la lancer :
- serveur maison : le service « worker » de docker compose tourne en continu et lance
  la tournée chaque jour à WORKER_HOUR_UTC (état gardé dans data/worker-state.json) ;
- en ligne (Vercel + Neon) : GitHub Actions lance `python -m app.jobs.worker --once`
  chaque nuit (.github/workflows/database.yml), sans limite de durée.
"""
import argparse
import json
import sys
import time
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

from app.core.config import settings

STATE_FILE = Path(settings.data_dir) / "worker-state.json"


def load_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text())
    except (OSError, json.JSONDecodeError):
        return {}


def save_state(state: dict) -> None:
    STATE_FILE.parent.mkdir(parents=True, exist_ok=True)
    STATE_FILE.write_text(json.dumps(state, indent=2))


def task_open_prices() -> None:
    from app.jobs.open_prices_import import run
    run()


def task_enrich() -> None:
    from app.jobs.enrich import run
    run()


def task_cleanup() -> None:
    from app.jobs.cleanup import run
    run()


# (nom, fonction, actif ?, période : "daily" | "weekly")
TASKS = [
    ("open_prices_import", task_open_prices, lambda: settings.enable_open_prices, "daily"),
    ("enrich_products", task_enrich, lambda: settings.enable_openfoodfacts, "daily"),
    ("cleanup", task_cleanup, lambda: True, "daily"),
]


def is_due(name: str, period: str, state: dict, now: datetime) -> bool:
    last = state.get(name)
    if last is None:
        return True  # jamais lancée : tout de suite
    if now.hour < settings.worker_hour_utc:
        return False
    today = now.date().isoformat()
    if period == "daily":
        return last < today
    week = now.strftime("%G-W%V")
    return datetime.fromisoformat(last).strftime("%G-W%V") != week and now.weekday() == 0


RETRY_AFTER_FAILURE = timedelta(hours=1)


def run_due(now: datetime | None = None) -> list[str]:
    now = now or datetime.now(timezone.utc)
    state = load_state()
    ran = []
    for name, func, enabled, period in TASKS:
        if not enabled() or not is_due(name, period, state, now):
            continue
        failed = state.get(f"{name}_failed_at")
        if failed and now - datetime.fromisoformat(failed) < RETRY_AFTER_FAILURE:
            continue
        print(f"[worker] {now:%Y-%m-%d %H:%M} UTC : {name}", flush=True)
        try:
            func()
            state[name] = now.date().isoformat()
            state.pop(f"{name}_failed_at", None)
        except Exception:
            traceback.print_exc()
            state[f"{name}_failed_at"] = now.isoformat()  # nouvel essai dans une heure
        save_state(state)
        ran.append(name)
    return ran


def run_all() -> dict[str, str]:
    """Toutes les tâches actives, tout de suite (une exécution GitHub Actions)."""
    results = {}
    for name, func, enabled, _ in TASKS:
        if not enabled():
            results[name] = "désactivée"
            continue
        print(f"[worker] {name}", flush=True)
        try:
            func()
            results[name] = "ok"
        except Exception:
            traceback.print_exc()
            results[name] = "échec"
    return results


def main() -> None:
    parser = argparse.ArgumentParser(description="Tâches de nuit de Pricer.")
    parser.add_argument("--once", action="store_true", help="lancer toutes les tâches maintenant, puis s'arrêter")
    args = parser.parse_args()
    if args.once:
        results = run_all()
        print("[worker] " + ", ".join(f"{k} : {v}" for k, v in results.items()), flush=True)
        sys.exit(1 if "échec" in results.values() else 0)

    print(f"[worker] démarré, tournée chaque jour à {settings.worker_hour_utc} h UTC", flush=True)
    time.sleep(30)  # laisse l'API appliquer les migrations
    while True:
        run_due()
        time.sleep(300)


if __name__ == "__main__":
    main()
