# Pricer

[![Backend CI](https://github.com/Selimcc/Pricer/actions/workflows/backend.yml/badge.svg)](https://github.com/Selimcc/Pricer/actions/workflows/backend.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Community-driven grocery price comparison. Scan a product, see where it is cheapest around you, and find out which store to do your whole shopping list in.

Prices come from the community (dated, geolocated observations with a photo), from supermarket receipts, from the [Open Prices](https://prices.openfoodfacts.org) open data and from the owner's weekly shopping on retailers' websites (labelled as such). Stores are real ones imported from OpenStreetMap, anywhere in the world. The app speaks French and English (it follows the phone's language) and shows each price in the currency of the store's country.

## Highlights

- **Serverless or self-hosted, same code.** Runs on Vercel + Neon (serverless Postgres) + Vercel Blob for free, or on a home PC with Docker Compose. The API detects where it runs and picks its photo storage, receipt OCR engine and access-key policy accordingly.
- **FastAPI + PostgreSQL/PostGIS.** "Around me" queries use `ST_DWithin` with a GiST index; stores are imported from OpenStreetMap once per area and kept in the database.
- **One receipt photo, every price of your shopping trip.** OCR with Tesseract (self-hosted) or the OCR.space API (serverless), a French receipt parser (quantities, items sold by weight, loyalty discounts, coupons), then line-to-product matching backed by a per-retailer collective memory: once someone confirms that `THON NAT 3X80G` is a given product, everyone's next receipts fill in by themselves.
- **Trust, not just prices.** Each price carries a confidence score (freshness with a 7-day half-life, Bayesian-averaged votes, photo and on-site GPS proof), and each contributor a reliability badge computed from how many of their reports others confirmed (rejections only count in the first 24 hours, when they mean the report was wrong rather than outdated). Observations more than 5 km from the store are refused, outliers are flagged, contributions are rate limited in the database (works across serverless instances), barcodes are validated by their check digit, and public photos are re-encoded without their EXIF data (no phone GPS position leaks).
- **Open data first, own data over time.** Nightly import of the full Open Prices export for a region (products and stores resolved in batches rather than one query per barcode), product sheets from Open Food Facts and its sister databases queried in parallel, and a provider interface so a new price source is one class.
- **Works anywhere, one currency at a time.** Towns are searched worldwide (Photon / OpenStreetMap, plus the French IGN geocoder for postcodes). Each store gets the country it actually sits in from OpenStreetMap boundaries, so stores on both sides of a border (Geneva and Annemasse, Basel and Saint-Louis) keep their own currency; a price is recorded in its store's currency and comparisons, histories and basket totals never add francs to euros. Currencies come from CLDR data, prices are formatted with `Intl`, and API messages follow `Accept-Language`.
- **Shopping list optimisation.** Estimated total per store, missing products, multi-store split when it is worth it, and equivalent private-label products substituted across retailers.
- **An installable web app that works in the store.** The same React Native code runs in Safari and Chrome: barcode scanning in WebAssembly, full-resolution photos from the phone's camera, a service worker so the app starts without network, and price reports queued offline then sent with the time they were seen (idempotent retries). Crashes are reported to the API and shown in the admin dashboard.
- **Production habits on a side project.** Alembic migrations applied during the Vercel build (production only) or at container start, 123 API tests against a real PostGIS database and a real OCR run, an end-to-end suite that drives the production web build in Chrome with a fake camera, a check that every sentence of the app has its English translation, ruff, GitHub Actions for the tests, the typecheck, the web build and the nightly import, Docker Compose, nightly backups and a named Cloudflare tunnel for the home server.

## Features

- Barcode scanner with product suggestions; unknown products can be created with a packaging photo
- Price comparison around you: one price per store (latest valid observation), unit price per kilo or litre, "good deal" badge; chains with no price nearby show the recent price of their nearest store within 50 km, so a scan always compares retailers
- Price observation with store choice, typed promotion and proof photo; "still this price / it changed" votes, a disputed price falls back to the previous one
- 90-day price history chart (regular vs promotional prices, usual price)
- Receipt capture and review: confirm, scan the item, search or skip each line, then publish
- Shopping list with a "where to shop" comparison
- Weekly shopping prices: the prices a personal shopping task reads on retailers' websites while filling its basket (human pace, the owner's own account) are posted on the web app's `/import` page and shown with the website's name, in the chain's store nearest to the given area (every store for chains with national prices); products of one shopping line become equivalents
- Anti-waste deals: short-dated products sold at a discount, reported by the community with the discount, a photo of the sticker and an on-site check, shown for 48 hours after the last "still there" and removed as soon as someone says it is gone; kept out of regular price comparisons
- Contributor profile with level and confirmations received
- Prices around your GPS position or around any town in the world you pick (name, or postcode in France), in the local currency
- French and English interface: follows the phone's language, can be changed in **Me → Language**
- Offline mode: last prices viewed stay available, price reports are sent when the network comes back
- Admin dashboard on the server (`/dashboard`, including the app's error reports) and OpenAPI docs (`/docs`)

## Architecture

```text
Phone: Expo / React Native app, or the same app in a browser (react-native-web + service worker)
        │ HTTPS + access key (X-Pricer-Key)
        ▼
FastAPI ──► PostgreSQL + PostGIS        online: Neon (pooled)      home: Docker container
   │    ──► photos                      online: Vercel Blob        home: disk, served under /uploads
   │    ──► receipt OCR                 online: OCR.space          home: Tesseract
   │
   ├──► Open Food Facts & sister databases   (product sheets)
   ├──► Open Prices                          (public prices, any currency)
   └──► Overpass / OpenStreetMap             (stores and the country each one is in)

The app also calls Photon (photon.komoot.io, OpenStreetMap data) and the IGN Géoplateforme directly
to search towns and name the current one.

nightly: Open Prices import + product enrichment   online: GitHub Actions   home: worker container
```

The phone never talks to the database directly. Online, the API runs as a single Vercel function in Frankfurt, next to the Neon database; schema migrations run during the production build. At home, PostgreSQL is only exposed on the host (127.0.0.1) and a Cloudflare tunnel gives the phone a fixed address.

**Stack:** Python 3.12, FastAPI, SQLAlchemy 2, Alembic, PostgreSQL 16 + PostGIS, Vercel, Neon, Vercel Blob, Tesseract / OCR.space, Docker Compose, Expo / React Native, react-native-web, TypeScript, Workbox, ZXing (WebAssembly), react-native-svg, Playwright, GitHub Actions.

## Run it locally

**Backend**

```bash
docker compose up --build -d
curl http://localhost:8000/health
```

On start-up, `python -m app.migrate` brings the database schema up to date (`SEED_DEMO=true` also adds fictional demo stores in central Paris).

**Mobile**

```bash
cd mobile
npm install
cp .env.example .env      # set the PC's Wi-Fi IP address
npx expo start
```

Scan the QR code with Expo Go; the phone and the PC must be on the same Wi-Fi. To test without moving, set `EXPO_PUBLIC_DEMO_LOCATION=true` in `mobile/.env` and scan `3017620422003`.

**Using it anywhere (4G)**

- **Online (recommended):** deploy the API on Vercel with a Neon database, a Vercel Blob store and nightly imports through GitHub Actions, all on free tiers. Step by step in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#online-vercel--neon).
- **Home server:** a Cloudflare tunnel in front of Docker Compose (`docker compose --profile tunnel up -d` for a temporary address, or a named tunnel on your domain), see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#home-server-docker).

Either way, put the address and the access key (`APP_API_KEY`) in `mobile/.env`, or in the app: **Moi → Serveur → Modifier**. Online, every request must carry `X-Pricer-Key`; at home, only those coming through the tunnel.

**Web version (iPhone without the App Store)**

The same app also runs in a browser (react-native-web), live at https://pricer.selim.ovh. On an iPhone it installs from Safari (**⋯ → Share → Add to Home Screen**) and opens full screen with its own icon; the app explains the steps on first launch, then asks for the access key. Barcodes are read by the browser's `BarcodeDetector` or, in Safari, by ZXing compiled to WebAssembly and served by the site itself; photos come from the phone's camera app at full resolution and are resized in the browser. A Workbox service worker keeps the app and the last prices on the phone, so it opens in a store without network. Locally: `cd mobile && npm run web`. Details in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#7-web-app-optional).

## Tests

```bash
cd backend
pip install -r requirements-dev.txt
TEST_DATABASE_URL=postgresql+psycopg://grocery:grocery_dev_password@localhost:5432/grocery_test pytest
```

The test database needs PostGIS and is emptied on every run. The receipt tests need `tesseract-ocr` and `tesseract-ocr-fra`. Network services (Vercel Blob, OCR.space, Open Prices) are replaced by fakes.

The web app has an end-to-end suite that runs the production build in Chrome, with a fake camera filming a barcode and a mocked API: onboarding, scanning, photo resizing, back button, offline reports, offline start, error reports, updates, anti-waste deals, location refused, a phone set to English (and switching language), a town outside France with prices in Swiss francs, desktop and iPhone layouts.

`npm run check:i18n` checks that every sentence passed to `t()` has its English translation in `src/i18n/en.ts`, with the same placeholders, and that no visible text was left untranslated.

```bash
cd mobile
npm run build:web
pip install -r e2e/requirements.txt && python -m playwright install chromium
python e2e/webapp_test.py
```

## Main endpoints

| | |
|---|---|
| `GET /health` · `GET /ping` | status (database, schema, photo storage, OCR engine), key check |
| `GET /products/{ean}` | product sheet (our database, then Open Food Facts) |
| `POST /products` · `POST /products/{ean}/image` | add an unknown product, add a packaging photo |
| `GET /products/{ean}/comparison` · `GET /products/{ean}/history` | current prices around a point, price history |
| `GET /stores/nearby` · `GET /stores/{id}` | nearby stores, latest prices in a store |
| `POST /observations` · `POST /observations/{id}/proof` · `POST /observations/{id}/vote` | report, prove, vote |
| `GET/POST/PATCH/DELETE /users/{id}/list` · `GET /users/{id}/list/comparison` | shopping list and store comparison |
| `GET /users/{id}/contributions` | contributor profile and reliability |
| `GET /deals/nearby` | anti-waste deals around a point, in a store or for a product |
| `POST /receipts` · `GET /receipts/{id}` · `PATCH /receipts/{id}/lines/{line}` · `POST /receipts/{id}/publish` | receipt upload, review and publishing |
| `POST /client-errors` · `GET /client-errors` | app error reports (also shown in `/dashboard`) |

Configuration lives in `backend/app/core/config.py`; the main environment variables are listed in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#configuration-reference).

## Known limitations

- Anonymous identity per device, no accounts yet: reliability is computed per device (a reinstall starts from scratch) and votes are not weighted by it yet.
- Items sold by weight are read from receipts but not published yet: they need per-category prices per kilo.
- Overpass is a free public service and can be slow or rate limited.
- Prices are never converted between currencies: near a border, a comparison shows the stores of the nearest country only.
- Distances are in kilometres everywhere, and receipts are read with a French parser.
- Online receipt reading depends on the OCR.space free tier (25,000 receipts a month, 500 a day per IP address).

## Roadmap

- Accounts (e-mail sign-in, pseudonym) and votes weighted by reliability
- Per-kilo prices for fresh produce, to publish weighted receipt items
- Store map in the app
- TestFlight build with EAS Update once more people test it

## Data

Open Prices and store data © OpenStreetMap and Open Food Facts contributors, under the ODbL. Community data is kept separate from ODbL data through each price's `source` field.

## License

Code under the [MIT](LICENSE) license © 2026 Selim Jabnoun.
