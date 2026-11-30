"""Tests de bout en bout de la version web de Pricer, sur le build de production (service worker compris).

L'API en ligne et le géocodeur de l'IGN sont simulés ; la caméra est une fausse caméra Chrome qui
filme un code-barres. Couvre : premier lancement et clé d'accès, scan (ZXing en WebAssembly),
photo du téléphone (réduite, redressée, sans métadonnées), bouton retour, relevé hors ligne puis
envoyé au retour du réseau, démarrage sans réseau, rapport d'erreur, onglets, mise à jour,
anti-gaspi (liste, photo de l'étiquette, votes, signalement, fiche magasin, fiabilité),
localisation refusée et choix de la ville, grand écran, iPhone (Safari 26).

    cd mobile && npm run build:web
    pip install -r e2e/requirements.txt && python -m playwright install chromium
    python e2e/webapp_test.py              # captures d'écran dans e2e/shots/

CHROME_PATH=/chemin/vers/chrome pour utiliser un autre Chrome que celui de Playwright.
"""
import argparse
import asyncio
import functools
import http.server
import io
import json
import os
import re
import shutil
import socketserver
import sys
import tempfile
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
from PIL import Image
from playwright.async_api import async_playwright

from barcode_video import write_video

HERE_DIR = Path(__file__).resolve().parent
parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
parser.add_argument("--dist", type=Path, default=HERE_DIR.parent / "dist", help="build web (npm run build:web)")
parser.add_argument("--shots", type=Path, default=HERE_DIR / "shots", help="dossier des captures d'écran")
ARGS = parser.parse_args()
DIST, SHOTS = ARGS.dist.resolve(), ARGS.shots.resolve()
SHOTS.mkdir(parents=True, exist_ok=True)
APP_VERSION = json.loads((HERE_DIR.parent / "app.json").read_text())["expo"]["version"]
PORT = 8766
SITE = f"http://127.0.0.1:{PORT}"
API = "https://pricer-nine.vercel.app"
KEY = "cle-de-test-e2e"
EAN = "3017620422003"
HERE = {"latitude": 48.9469, "longitude": 2.1456}  # Maisons-Laffitte
POISSY = {"latitude": 48.9289, "longitude": 2.0457}
IPHONE_UA = ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 "
             "(KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1")
CORS = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS"}

PRODUCT = {"id": 1, "ean": EAN, "name": "Nutella", "brand": "Ferrero", "quantity": "400 g", "image_url": None,
           "source": "off", "family": "Alimentation", "needs_photo": True}
ROW = {"observation_id": 9, "store_id": 3, "store_name": "Carrefour City", "chain": "Carrefour City",
       "store_city": "Maisons-Laffitte", "store_latitude": 48.947, "store_longitude": 2.146, "distance_km": 0.3,
       "price": 3.49, "unit_price": 8.73, "unit_price_label": "€/kg", "regular_price": None, "is_promotion": False,
       "promotion_type": None, "promotion_label": None, "observed_at": "2026-11-20T12:00:00+00:00",
       "freshness": 80, "freshness_label": "Il y a 10 jours", "confidence": 70, "confidence_level": "medium",
       "community": 50, "confirmations": 1, "rejections": 0, "confirmation_score": 1, "gps_verified": True,
       "has_proof": False, "proof_image_url": None, "source": "community", "source_label": "Communauté",
       "is_mine": False, "my_vote": None, "rank": 1, "savings_vs_best": 0}
STORES = [
    {"id": 3, "chain": "Carrefour City", "name": "Carrefour City", "city": "Maisons-Laffitte",
     "latitude": 48.947, "longitude": 2.146, "distance_km": 0.08},
    {"id": 4, "chain": "Lidl", "name": "Lidl", "city": "Maisons-Laffitte",
     "latitude": 48.951, "longitude": 2.152, "distance_km": 0.7},
]
def deal(id, ean, product, chain, store_id, price, regular, minutes_ago, confirmations, contributor, **kw):
    seen = (datetime.now(timezone.utc) - timedelta(minutes=minutes_ago)).isoformat()
    expires = (datetime.now(timezone.utc) + timedelta(hours=48) - timedelta(minutes=minutes_ago)).isoformat()
    return {"id": id, "ean": ean, "product": product, "brand": None, "quantity": None, "image_url": None,
            "store_id": store_id, "chain": chain, "store_name": chain, "store_city": "Maisons-Laffitte",
            "store_latitude": 48.947, "store_longitude": 2.146, "distance_km": 0.3, "price": price,
            "regular_price": regular, "discount_percent": round((1 - price / regular) * 100) if regular else None,
            "observed_at": seen, "last_confirmed_at": seen, "expires_at": expires, "confirmations": confirmations,
            "my_vote": None, "is_mine": False, "has_proof": False, "proof_image_url": None, "gps_verified": False,
            "source": "community", "source_label": "Communauté", "contributor": contributor, **kw}


TRUSTED = {"level": "trusted", "label": "Contributeur fiable", "confirmed": 7, "disputed": 0, "observations": 9}
NEWCOMER = {"level": "new", "label": "Nouveau contributeur", "confirmed": 0, "disputed": 0, "observations": 1}


def sample_deals():
    return [
        deal(501, EAN, "Nutella", "Carrefour City", 3, 1.75, 3.49, 25, 2, TRUSTED, has_proof=True, gps_verified=True,
             proof_image_url="https://images.example.org/etiquette.png"),
        deal(502, "3228857000166", "Pain de mie complet", "Lidl", 4, 0.89, None, 180, 0, NEWCOMER),
    ]


RECENT = [{"id": 9, "ean": EAN, "product": "Nutella", "brand": "Ferrero", "image_url": None, "store": "Carrefour City",
           "chain": "Carrefour City", "city": "Maisons-Laffitte", "price": 3.49, "promotion": None,
           "observed_at": "2026-11-20T12:00:00+00:00", "source": "community", "distance_km": 0.3,
           "confidence_level": "medium"}]

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = ""):
    results.append((name, bool(ok), detail))
    print(("  ok   " if ok else "  ÉCHEC ") + name + (f" — {detail}" if detail and not ok else ""), flush=True)


# ---- Site statique (comme Vercel : toute adresse inconnue renvoie l'app) ----------------------------

class Site(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, ".wasm": "application/wasm",
                      ".js": "text/javascript", ".json": "application/json"}

    def send_head(self):
        path = Path(self.translate_path(self.path))
        if not path.exists():
            self.path = "/index.html"
        return super().send_head()

    def end_headers(self):
        if self.path.endswith("/sw.js"):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


# ---- API simulée ------------------------------------------------------------------------------------

def parse_multipart(body: bytes, content_type: str) -> dict:
    boundary = content_type.split("boundary=")[1].strip().strip('"').encode()
    parts = {}
    for part in body.split(b"--" + boundary):
        if b"\r\n\r\n" not in part:
            continue
        head, data = part.split(b"\r\n\r\n", 1)
        name = re.search(rb'name="([^"]+)"', head)
        if not name:
            continue
        parts[name.group(1).decode()] = {"head": head.decode("latin-1"), "data": data[:-2] if data.endswith(b"\r\n") else data}
    return parts


class Api:
    def __init__(self, deals: bool = False):
        self.calls: list[str] = []
        self.offline = False
        self.observations: list[dict] = []
        self.errors: list[dict] = []
        self.uploads: list[dict] = []
        self.votes: list[tuple[int, int]] = []
        self.deals = sample_deals() if deals else []
        self.product = dict(PRODUCT)

    async def handle(self, route):
        request = route.request
        path = request.url[len(API):]
        if request.method == "OPTIONS":
            await route.fulfill(status=204, headers=CORS)
            return
        if self.offline:
            await route.abort("internetdisconnected")
            return
        self.calls.append(f"{request.method} {path}")
        if not path.startswith("/health") and request.headers.get("x-pricer-key") != KEY:
            await self.reply(route, 401, {"detail": {"code": "api_key_required", "message": "Clé d'accès manquante ou invalide."}})
            return
        status, body = self.answer(request, path)
        await self.reply(route, status, body)

    @staticmethod
    async def reply(route, status, body):
        await route.fulfill(status=status, content_type="application/json", headers=CORS, body=json.dumps(body))

    def answer(self, request, path):
        method = request.method
        if path.startswith("/health"):
            return 200, {"status": "ok", "version": APP_VERSION, "hosting": "vercel", "photos": "vercel_blob",
                         "receipts": "off", "database": "ok", "schema": "ok"}
        if path.startswith("/ping"):
            return 200, {"pong": True, "version": APP_VERSION}
        if path.startswith("/observations/recent"):
            return 200, RECENT if "latitude=" in path else []
        if path.startswith(f"/products/{EAN}/comparison"):
            return 200, {"product": self.product, "results": [ROW], "best_price": 3.49, "store_count": 1,
                         "potential_savings": 0, "nearest_store_id": 3, "price_stats": None, "deal": None,
                         "sources": {"community": 1}, "area": {"radius_km": 10, "stores_in_area": 12, "osm_import": "cached"},
                         "equivalents": [], "fallback": None}
        if path.startswith(f"/products/{EAN}/history"):
            return 200, {"product": self.product, "stats": None, "points": []}
        if path.startswith(f"/products/{EAN}/image") and method == "POST":
            parts = parse_multipart(request.post_data_buffer or b"", request.headers.get("content-type", ""))
            file = parts.get("file", {})
            self.uploads.append({"head": file.get("head", ""), "data": file.get("data", b""),
                                 "user_id": parts.get("user_id", {}).get("data", b"").decode()})
            self.product = {**self.product, "image_url": "https://images.example.org/nutella.png", "needs_photo": False}
            return 200, self.product
        if path.startswith(f"/products/{EAN}"):
            return 200, self.product
        if path.startswith("/stores/nearby"):
            return 200, STORES
        store_page = re.match(r"^/stores/(\d+)", path)
        if store_page:
            store = next((s for s in STORES if s["id"] == int(store_page.group(1))), None)
            if not store:
                return 404, {"detail": {"code": "store_not_found", "message": "Magasin introuvable."}}
            return 200, {"store": {**store, "address": "12 rue de Paris", "postcode": "78600", "price_count": 0,
                                   "last_price_at": None, "source": "osm", "shop_type": "supermarket"}, "prices": []}
        if path.startswith("/deals/nearby"):
            found = self.deals
            ean = re.search(r"[?&]ean=(\d+)", path)
            store_id = re.search(r"[?&]store_id=(\d+)", path)
            if ean:
                found = [d for d in found if d["ean"] == ean.group(1)]
            if store_id:
                found = [d for d in found if d["store_id"] == int(store_id.group(1))]
            return 200, found
        voted = re.match(r"^/observations/(\d+)/vote$", path)
        if voted and method == "POST":
            value = json.loads(request.post_data or "{}").get("vote")
            observation_id = int(voted.group(1))
            self.votes.append((observation_id, value))
            if value == -1:
                self.deals = [d for d in self.deals if d["id"] != observation_id]
            return 200, {"confirmations": 1, "rejections": 0, "my_vote": value, "disputed": False,
                         "confidence": 60, "confidence_level": "medium"}
        if path == "/observations" and method == "POST":
            body = json.loads(request.post_data or "{}")
            self.observations.append({**body, "_received_at": datetime.now(timezone.utc).isoformat()})
            clearance = body.get("promotion_type") == "clearance"
            return 200, {"id": 100 + len(self.observations), "status": "created", "gps_verified": True,
                         "gps_distance_m": 12, "flagged": False,
                         "message": ("Merci ! Ton bon plan anti-gaspi est visible autour de toi pendant 48 h." if clearance
                                     else "Merci ! Ton prix est en ligne.")}
        if path == "/client-errors" and method == "POST":
            self.errors.append(json.loads(request.post_data or "{}"))
            return 202, {"stored": True}
        if re.match(r"^/users/[^/]+/list", path):
            return 200, []
        if re.match(r"^/users/[^/]+/contributions", path):
            return 200, {"user_id": "u", "price_count": len(self.observations), "confirmations_received": 0, "votes_cast": 0,
                         "store_count": 1 if self.observations else 0, "proof_count": 0, "products_added": 0,
                         "photos_added": len(self.uploads), "score": 12, "recent": [],
                         "reliability": {"level": "regular", "label": "2 relevés confirmés", "confirmed": 2, "disputed": 0,
                                         "observations": 5},
                         "level": {"name": "Curieux", "next_name": "Éclaireur", "next_at": 50, "progress": 0.24}}
        return 404, {"detail": "Not Found"}


async def geocoder(route):
    url = route.request.url
    if "/reverse" in url:
        body = {"features": [{"properties": {"city": "Maisons-Laffitte", "postcode": "78600"}}]}
    elif "q=pois" in url.lower():
        body = {"features": [{"geometry": {"coordinates": [POISSY["longitude"], POISSY["latitude"]]},
                              "properties": {"name": "Poissy", "postcode": "78300", "context": "78, Yvelines, Île-de-France"}}]}
    else:
        body = {"features": []}
    await route.fulfill(status=200, content_type="application/json", headers=CORS, body=json.dumps(body))


PNG = io.BytesIO()
Image.new("RGB", (64, 64), (230, 200, 120)).save(PNG, format="PNG")


async def images(route):
    await route.fulfill(status=200, content_type="image/png", body=PNG.getvalue())


def phone_photo(path: Path):
    """Photo comme celle d'un téléphone : 12 Mpx, lourde, enregistrée couchée avec l'orientation EXIF 6
    (à tourner de 90° vers la droite). Bande rouge à gauche de l'image enregistrée = en haut une fois tournée."""
    rng = np.random.default_rng(1)
    pixels = np.clip(rng.normal(170, 28, (3024, 4032, 3)), 0, 255).astype(np.uint8)
    pixels[:, :600] = (220, 30, 30)
    image = Image.fromarray(pixels)
    exif = Image.Exif()
    exif[0x0112] = 6
    image.save(path, quality=92, exif=exif.tobytes())


# ---- Outils ---------------------------------------------------------------------------------------------

async def new_context(browser, api, **overrides):
    options = dict(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True,
                   locale="fr-FR", timezone_id="Europe/Paris", permissions=["geolocation", "camera"],
                   geolocation=HERE, service_workers="allow")
    options.update(overrides)
    context = await browser.new_context(**options)
    await context.route(f"{API}/**", api.handle)
    await context.route("https://data.geopf.fr/**", geocoder)
    await context.route("https://images.example.org/**", images)
    await context.route("https://fastly.jsdelivr.net/**", lambda r: r.abort())
    return context


def watch(page, errors):
    expected = ("ERR_INTERNET_DISCONNECTED", "status of 401", "status of 404", "net::ERR_FAILED")
    page.on("console", lambda m: m.type == "error" and not any(e in m.text for e in expected) and errors.append(m.text))
    page.on("pageerror", lambda e: "e2e-boom" not in str(e) and errors.append(f"pageerror: {e}"))


async def shot(page, name):
    await page.screenshot(path=str(SHOTS / f"{name}.png"))


async def visible(page, text, timeout=8000):
    try:
        await page.get_by_text(text).first.wait_for(state="visible", timeout=timeout)
        return True
    except Exception:
        return False


async def labelled(page, label, state="visible", timeout=8000):
    """Élément trouvé par son libellé d'accessibilité (boutons icônes)."""
    try:
        await page.get_by_label(label).first.wait_for(state=state, timeout=timeout)
        return True
    except Exception:
        return False


async def gone(page, text, timeout=8000):
    try:
        await page.get_by_text(text).first.wait_for(state="hidden", timeout=timeout)
        return True
    except Exception:
        return False


async def until(predicate, timeout=10.0):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return True
        await asyncio.sleep(0.2)
    return predicate()


async def open_product_by_code(page):
    box = page.get_by_label("Code-barres")
    await box.fill(EAN)
    await box.press("Enter")
    return await visible(page, "Relever un prix", 15000)


async def set_offline(context, api, offline: bool):
    api.offline = offline
    await context.set_offline(offline)


# ---- Parcours ---------------------------------------------------------------------------------------------

async def journey(browser, photo: Path):
    """Premier lancement, scan, photo, retour, relevé hors ligne, app hors ligne, erreurs, mise à jour."""
    print("\nParcours principal (téléphone Android, Chrome)")
    api, errors = Api(), []
    context = await new_context(browser, api)
    page = await context.new_page()
    watch(page, errors)

    # 1. Premier lancement : la clé d'accès
    await page.goto(SITE + "/")
    check("bienvenue : demande la clé d'accès", await visible(page, "Ta clé d'accès", 30000))
    check("bienvenue : pas d'encart d'installation hors iPhone", not await visible(page, "D'abord, installe l'app", 500))
    await shot(page, "01-bienvenue")
    await page.get_by_label("Clé d'accès").fill("mauvaise-cle")
    await page.get_by_text("Continuer").click()
    check("bienvenue : mauvaise clé refusée", await visible(page, "Cette clé n'est pas la bonne"))
    await shot(page, "02-bienvenue-erreur")
    await page.get_by_label("Clé d'accès").fill(KEY)
    await page.get_by_text("Continuer").click()
    check("bienvenue : bonne clé, accueil affiché", await visible(page, "et voir où il est le moins cher", 15000))
    stored = await page.evaluate("localStorage.getItem('pricer.apiKey')")
    check("clé gardée dans l'app", stored == KEY, str(stored))

    # 2. Accueil
    check("accueil : nom de la ville affiché", await visible(page, "Maisons-Laffitte", 10000))
    check("accueil : prix autour de toi", await visible(page, "Prix relevés autour de toi", 10000))
    check("accueil : carte « ticket de caisse » masquée (lecture coupée)", not await visible(page, "Scanner un ticket de caisse", 500))
    await page.wait_for_timeout(800)
    await shot(page, "03-accueil")

    # 3. Scan (fausse caméra -> ZXing WebAssembly)
    await page.get_by_label("Scanner un produit").first.click()
    await page.wait_for_timeout(1200)
    await shot(page, "04-scanner")
    scanned = await until(lambda: any(c.startswith(f"GET /products/{EAN}") for c in api.calls), 25)
    check("scanner : code-barres lu", scanned)
    check("scanner : fiche produit ouverte", await visible(page, "Relever un prix", 15000))
    await page.wait_for_timeout(800)
    await shot(page, "05-fiche")

    # 4. Bouton retour du navigateur : la fiche se ferme, l'app reste ouverte
    await page.go_back()
    check("retour : revient à l'accueil", await visible(page, "et voir où il est le moins cher"))
    check("retour : l'app est toujours là", page.url.startswith(SITE))

    # 5. Photo du produit : fichier du téléphone (12 Mpx, orientation EXIF) -> réduit, redressé, envoyé
    check("saisie du code : fiche ouverte", await open_product_by_code(page))
    await page.get_by_label("Ajouter une photo du produit").first.click()
    check("photo : feuille ouverte", await visible(page, "Photo du produit"))
    await page.wait_for_timeout(700)
    await shot(page, "06-photo-feuille")
    await page.locator("input[type=file]").set_input_files(str(photo))
    check("photo : envoyée", await until(lambda: bool(api.uploads), 20))
    if api.uploads:
        upload = api.uploads[-1]
        image = Image.open(io.BytesIO(upload["data"]))
        top = np.asarray(image.convert("RGB"))[: image.height // 10].mean(axis=(0, 1))
        check("photo : JPEG", image.format == "JPEG" and "image/jpeg" in upload["head"], upload["head"][:120])
        check("photo : réduite à 1200 px, en portrait", image.size == (900, 1200), str(image.size))
        check("photo : remise à l'endroit (EXIF)", top[0] > 150 and top[1] < 90, f"haut de l'image : {top.round()}")
        check("photo : métadonnées effacées", 0x0112 not in image.getexif(), str(dict(image.getexif())))
        check("photo : légère", len(upload["data"]) < 600_000, f"{len(upload['data']) // 1024} Ko (original {photo.stat().st_size // 1024} Ko)")
    check("photo : merci affiché", await visible(page, "La fiche du produit est complétée"))
    await page.wait_for_timeout(600)
    await shot(page, "07-fiche-avec-photo")

    # 6. Retour sur une feuille ouverte : seule la feuille se ferme
    await page.get_by_text("Relever un prix").first.click()
    check("relevé : feuille ouverte", await visible(page, "Dans quel magasin ?"))
    await page.go_back()
    check("retour : ferme la feuille", await gone(page, "Dans quel magasin ?"))
    check("retour : reste sur la fiche", await visible(page, "Relever un prix"))

    # 7. Relevé sans réseau : gardé, puis envoyé tout seul au retour du réseau
    await page.get_by_text("Relever un prix").first.click()
    check("relevé : magasins proposés", await visible(page, "Lidl"))
    await page.get_by_label("Prix affiché en euros").fill("3,29")
    await page.wait_for_timeout(500)
    await shot(page, "08-releve")
    await set_offline(context, api, True)
    before = datetime.now(timezone.utc)
    await page.get_by_text("Publier le prix").click()
    check("hors ligne : relevé gardé", await visible(page, "ton relevé est gardé"))
    check("hors ligne : bandeau affiché", await visible(page, "Hors ligne"))
    await page.go_back()
    check("hors ligne : 1 relevé en attente", await visible(page, "1 relevé en attente d'envoi."))
    await shot(page, "09-hors-ligne-attente")
    await page.wait_for_timeout(1500)
    await set_offline(context, api, False)
    check("réseau revenu : relevé envoyé", await until(lambda: bool(api.observations), 20))
    if api.observations:
        sent = api.observations[-1]
        observed = datetime.fromisoformat(sent.get("observed_at", "").replace("Z", "+00:00")) if sent.get("observed_at") else None
        received = datetime.fromisoformat(sent["_received_at"])
        check("envoi : heure du relevé conservée", observed is not None and before <= observed < received and (received - observed).total_seconds() > 1,
              f"observed_at={sent.get('observed_at')} reçu={sent['_received_at']}")
        check("envoi : identifiant anti-doublon", bool(re.fullmatch(r"[A-Za-z0-9_\-]{8,48}", sent.get("client_ref", ""))), str(sent.get("client_ref")))
        check("envoi : bon prix et bon magasin", sent.get("price") == "3.29" and sent.get("store_id") == 3, f"{sent.get('price')} / {sent.get('store_id')}")
    check("envoi : confirmation affichée", await visible(page, "Relevé envoyé"))
    check("envoi : plus rien en attente", await gone(page, "en attente d'envoi"))
    await shot(page, "10-envoye")

    # 8. Service worker : l'app redémarre sans réseau, avec les derniers prix consultés
    ready = await page.evaluate("""async () => {
        const reg = await navigator.serviceWorker.ready;
        for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise(r => setTimeout(r, 100));
        return !!reg.active && !!navigator.serviceWorker.controller;
    }""")
    check("service worker actif", ready)
    await page.wait_for_timeout(1500)  # fin du préchargement
    await set_offline(context, api, True)
    await page.reload()
    check("hors ligne : l'app redémarre", await visible(page, "et voir où il est le moins cher", 15000))
    check("hors ligne : bandeau au démarrage", await visible(page, "Hors ligne"))
    await shot(page, "11-demarrage-hors-ligne")
    await page.get_by_text("Nutella").first.click()
    check("hors ligne : dernier prix consulté visible", await visible(page, "Carrefour City", 10000))
    await page.wait_for_timeout(600)
    await shot(page, "12-fiche-hors-ligne")
    await set_offline(context, api, False)
    await page.go_back()

    # 9. Erreur JavaScript : signalée au serveur, avec l'écran et la version
    await page.evaluate("setTimeout(() => { throw new Error('e2e-boom') }, 0)")
    check("erreur : signalée", await until(lambda: any("e2e-boom" in e.get("message", "") for e in api.errors), 10))
    if api.errors:
        report = next((e for e in api.errors if "e2e-boom" in e.get("message", "")), api.errors[-1])
        check("erreur : contexte joint", report.get("platform") == "web" and report.get("app_version") == APP_VERSION
              and report.get("route") == "tab:home" and str(report.get("user_id", "")).startswith("u-"), json.dumps(report)[:300])

    # 10. Onglets
    await page.get_by_role("tab", name="Moi").click()
    check("onglet Moi : versions de l'app et du serveur", await visible(page, f"Pricer {APP_VERSION} · serveur {APP_VERSION}"))
    check("onglet Moi : lieu des prix", await visible(page, "Ta position (Maisons-Laffitte)"))
    await shot(page, "14-moi")
    await page.get_by_role("tab", name="Magasins").click()
    check("onglet Magasins : magasins proches", await visible(page, "Lidl", 10000))
    await page.get_by_role("tab", name="Ma liste").click()
    await page.wait_for_timeout(800)
    await shot(page, "15-liste")
    await page.get_by_role("tab", name="Accueil").click()
    check("onglets : retour à l'accueil", await visible(page, "et voir où il est le moins cher"))

    # 11. Nouvelle version en ligne : proposée, installée sur demande
    sw = DIST / "sw.js"
    original = sw.read_text()
    try:
        sw.write_text(original + "\n// nouvelle version (test)\n")
        await page.evaluate("navigator.serviceWorker.getRegistration().then(r => r && r.update())")
        check("mise à jour : proposée", await visible(page, "Une nouvelle version de Pricer est prête.", 20000))
        await shot(page, "13-mise-a-jour")
        async with page.expect_navigation(timeout=15000):
            await page.get_by_text("Mettre à jour").click()
        check("mise à jour : app rechargée", await visible(page, "et voir où il est le moins cher", 15000))
        waiting = await page.evaluate("navigator.serviceWorker.getRegistration().then(r => !!(r && r.waiting))")
        check("mise à jour : installée", not waiting and not await visible(page, "Une nouvelle version", 1000))
    finally:
        sw.write_text(original)

    check("parcours : aucune erreur dans la console", not errors, " | ".join(errors[:5]))
    await context.close()


async def anti_gaspi(browser):
    """Bons plans anti-gaspi : accueil, liste, photo de l'étiquette, votes, signalement, fiche magasin, profil."""
    print("\nAnti-gaspi")
    api, errors = Api(deals=True), []
    context = await new_context(browser, api)
    await context.add_init_script(f"localStorage.setItem('pricer.apiKey', {json.dumps(KEY)})")
    page = await context.new_page()
    watch(page, errors)
    await page.goto(SITE + "/")

    check("accueil : rubrique anti-gaspi", await visible(page, "Anti-gaspi autour de toi", 20000))
    check("accueil : remise affichée", await visible(page, "−50 %"))
    await page.wait_for_timeout(600)
    await shot(page, "50-accueil-anti-gaspi")

    await page.get_by_text("Tout voir").click()
    check("liste : page anti-gaspi", await visible(page, "Produits à date courte autour de toi"))
    check("liste : fiabilité de la personne qui a posté", await visible(page, "Contributeur fiable"))
    check("liste : preuves affichées", await visible(page, "Photo de l'étiquette") and await visible(page, "Confirmé par 2 personnes"))
    check("liste : produit sans remise connue", await visible(page, "Date courte") and await visible(page, "Nouveau contributeur"))
    await page.wait_for_timeout(500)
    await shot(page, "51-anti-gaspi")

    await page.get_by_label("Voir la photo de l'étiquette").click()
    check("photo : affichée en grand", await labelled(page, "Fermer la photo"))
    await page.wait_for_timeout(500)
    await shot(page, "52-photo-etiquette")
    await page.go_back()
    check("photo : fermée par le bouton retour", await labelled(page, "Fermer la photo", state="hidden"))

    await page.get_by_role("button", name="Toujours là").first.click()
    check("vote : « toujours là » envoyé", await until(lambda: (501, 1) in api.votes, 8))
    check("vote : merci affiché", await visible(page, "C'est confirmé pour les suivants"))
    check("vote : bouton à jour", await visible(page, "Merci, tu l'as confirmé."))
    await page.get_by_role("button", name="Plus là").nth(1).click()
    check("vote : « plus là » envoyé", await until(lambda: (502, -1) in api.votes, 8))
    check("vote : bon plan retiré de la liste", await gone(page, "Pain de mie complet"))

    # Signaler un produit à date courte : scan -> fiche -> feuille déjà en mode « date courte »
    await page.get_by_text("Signaler une date courte").click()
    check("signaler : scanner en mode date courte", await visible(page, "Scanne le produit à date courte"))
    check("signaler : code lu, feuille ouverte", await visible(page, "Bon plan anti-gaspi", 25000))
    check("signaler : magasins proposés", await visible(page, "Lidl"))
    await page.get_by_label("Prix affiché en euros").fill("1,75")
    await page.get_by_label("Prix sans la promo").fill("1,20")
    check("signaler : prix barré trop bas refusé", await visible(page, "doit être plus élevé que le prix affiché"))
    await page.get_by_label("Prix sans la promo").fill("3,49")
    check("signaler : remise calculée", await visible(page, "Soit −50 % sur le prix normal."))
    await page.wait_for_timeout(400)
    await shot(page, "53-signaler")
    await page.get_by_text("Publier le bon plan").click()
    check("signaler : envoyé", await until(lambda: bool(api.observations), 10))
    if api.observations:
        sent = api.observations[-1]
        check("signaler : date courte, prix et prix barré", sent.get("is_promotion") is True
              and sent.get("promotion_type") == "clearance" and sent.get("price") == "1.75"
              and sent.get("regular_price") == "3.49", json.dumps(sent)[:300])
    check("signaler : merci affiché", await visible(page, "Ton bon plan anti-gaspi est visible"))
    check("fiche produit : bon plan en cours rappelé", await visible(page, "En date courte autour de toi"))
    await page.wait_for_timeout(500)
    await shot(page, "54-fiche-bon-plan")

    # Fiche magasin et profil
    await page.go_back()
    await page.go_back()
    await page.get_by_role("tab", name="Magasins").click()
    await page.get_by_text("Carrefour City").first.click()
    check("magasin : bons plans du magasin", await visible(page, "Anti-gaspi ici", 10000))
    await page.wait_for_timeout(500)
    await shot(page, "55-magasin")
    await page.go_back()
    await page.get_by_role("tab", name="Moi").click()
    check("profil : fiabilité affichée", await visible(page, "2 relevés confirmés", 10000))
    await shot(page, "56-profil")
    check("anti-gaspi : aucune erreur dans la console", not errors, " | ".join(errors[:5]))
    await context.close()


async def location_denied(browser):
    print("\nLocalisation refusée -> choix de la ville")
    api, errors = Api(), []
    context = await new_context(browser, api, permissions=["camera"], geolocation=None)
    await context.add_init_script(f"localStorage.setItem('pricer.apiKey', {json.dumps(KEY)})")
    page = await context.new_page()
    watch(page, errors)
    await page.goto(SITE + "/")
    check("refus : la question est posée", await visible(page, "Où fais-tu tes courses ?", 20000))
    await shot(page, "20-localisation-refusee")
    await page.get_by_text("Choisir ma ville").click()
    await page.get_by_label("Ville ou code postal").fill("pois")
    check("ville : résultat proposé", await visible(page, "78300"))
    check("refus : pas de prix d'un autre endroit présentés comme proches", not await visible(page, "Prix relevés autour", 300))
    await page.wait_for_timeout(500)
    await shot(page, "21-choix-ville")
    await page.get_by_label("Poissy 78300").click()
    check("ville : choisie", await visible(page, "Prix autour de Poissy."))
    poissy = f"latitude={POISSY['latitude']:.5f}"
    check("ville : prix cherchés autour de Poissy", await until(lambda: any(poissy in c for c in api.calls), 10), " ; ".join(api.calls[-4:]))
    await page.reload()
    check("ville : gardée après redémarrage", await visible(page, "Poissy", 15000))
    check("ville : prix présentés autour de la ville", await visible(page, "Prix relevés autour de Poissy", 10000))
    await shot(page, "22-poissy")
    check("refus : aucune erreur dans la console", not errors, " | ".join(errors[:5]))
    await context.close()


async def desktop(browser):
    print("\nOrdinateur (grand écran)")
    api, errors = Api(), []
    context = await new_context(browser, api, viewport={"width": 1440, "height": 900}, device_scale_factor=1,
                                is_mobile=False, has_touch=False)
    await context.add_init_script(f"localStorage.setItem('pricer.apiKey', {json.dumps(KEY)})")
    page = await context.new_page()
    watch(page, errors)
    await page.goto(SITE + "/")
    await visible(page, "et voir où il est le moins cher", 20000)
    box = await page.get_by_label("Scanner un produit").first.bounding_box()
    check("ordinateur : colonne de 480 px centrée", box is not None and abs(box["x"] - (480 + 16)) <= 2 and box["width"] <= 450, str(box))
    await shot(page, "30-ordinateur")
    await page.get_by_label(re.compile("^Lieu des prix")).click()
    await visible(page, "Ou choisis une ville")
    await page.wait_for_timeout(700)
    field = await page.get_by_label("Ville ou code postal").bounding_box()
    check("ordinateur : fenêtres dans la colonne", field is not None and field["x"] >= 480 and field["x"] + field["width"] <= 960, str(field))
    await shot(page, "31-ordinateur-fenetre")
    check("ordinateur : aucune erreur dans la console", not errors, " | ".join(errors[:5]))
    await context.close()


async def iphone(browser):
    print("\niPhone (Safari 26)")
    api, errors = Api(), []
    context = await new_context(browser, api, user_agent=IPHONE_UA)
    page = await context.new_page()
    watch(page, errors)
    await page.goto(SITE + "/")
    check("iPhone : installation expliquée avant la clé", await visible(page, "D'abord, installe l'app", 20000))
    check("iPhone : gestes de Safari 26 (menu ⋯)", await visible(page, "à côté de l'adresse"))
    await shot(page, "40-iphone-bienvenue")
    await page.get_by_label("Clé d'accès").fill(KEY)
    await page.get_by_text("Continuer").click()
    await visible(page, "et voir où il est le moins cher", 15000)
    check("iPhone : rappel d'installation sur l'accueil", await visible(page, "Installe Pricer sur ton écran d'accueil"))
    await page.get_by_label("Masquer").click()
    check("iPhone : rappel masquable", await gone(page, "Installe Pricer sur ton écran d'accueil"))
    await page.reload()
    await visible(page, "et voir où il est le moins cher", 15000)
    check("iPhone : rappel masqué pour de bon", not await visible(page, "Installe Pricer sur ton écran d'accueil", 1500))
    check("iPhone : aucune erreur dans la console", not errors, " | ".join(errors[:5]))
    await context.close()


async def main():
    if not (DIST / "index.html").exists() or not (DIST / "sw.js").exists():
        sys.exit(f"Build web introuvable dans {DIST} : lance d'abord npm run build:web")
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    server = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), functools.partial(Site, directory=str(DIST)))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    work = Path(tempfile.mkdtemp(prefix="pricer-e2e-"))
    video = write_video(EAN, work / "camera.y4m")
    photo = work / "photo-telephone.jpg"
    phone_photo(photo)
    chrome = os.environ.get("CHROME_PATH")
    try:
        async with async_playwright() as p:
            browser = await p.chromium.launch(
                **({"executable_path": chrome} if chrome else {"channel": "chromium"}),
                args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream",
                      f"--use-file-for-fake-video-capture={video}"])
            for scenario in (journey, anti_gaspi, location_denied, desktop, iphone):
                try:
                    await (scenario(browser, photo) if scenario is journey else scenario(browser))
                except Exception as e:  # un scénario planté ne doit pas cacher les autres
                    check(f"{scenario.__name__} : déroulé complet", False, repr(e)[:400])
            await browser.close()
    finally:
        server.shutdown()
        shutil.rmtree(work, ignore_errors=True)
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} vérifications réussies")
    sys.exit(1 if failed else 0)


asyncio.run(main())
