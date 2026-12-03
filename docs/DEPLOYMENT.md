# Deploying Pricer

The same code runs in two places. Pick one; the phone app works with both.

| | **Online (recommended)** | **Home server** |
|---|---|---|
| API | Vercel (one Python function) | Docker on a PC |
| Database | Neon (serverless Postgres + PostGIS) | PostgreSQL + PostGIS container |
| Photos | Vercel Blob | Disk (`uploads` volume) |
| Receipt reading | OCR.space free API | Tesseract, inside the image |
| Nightly Open Prices import | GitHub Actions | `worker` container |
| Phone access | Anywhere, fixed `https://` address | Wi-Fi, or a Cloudflare tunnel |
| Cost | Free tiers | Free (the PC stays on) |

The API detects where it runs (Vercel sets `VERCEL=1`) and adapts: photo storage, receipt engine and access key are chosen automatically. `GET /health` shows what it picked.

---

## Online: Vercel + Neon

You need a Vercel account (the free Hobby plan is for personal, non-commercial projects) and, for receipts, a free OCR.space API key from [ocr.space/OCRAPI](https://ocr.space/OCRAPI).

### 1. Create the Vercel project

1. [vercel.com/new](https://vercel.com/new) → import the `Selimcc/Pricer` repository.
2. **Root Directory: `backend`**. Vercel detects FastAPI; leave the build settings empty.
3. Add two environment variables before deploying:
   - `APP_API_KEY`: a long random value, for example the output of `python -c "import secrets; print(secrets.token_urlsafe(32))"`. Every request must then carry it in the `X-Pricer-Key` header (the app does it).
   - `OCR_SPACE_API_KEY`: your OCR.space key.
4. Deploy. The first build prints `Aucune base reliée au projet … migration ignorée`: expected, the database comes next.

`backend/vercel.json` runs the API in Frankfurt (`fra1`), next to the database.

### 2. Add the database (Neon)

1. In the project: **Storage → Create Database → Neon**. Region **Frankfurt (AWS eu-central-1)**, Free plan.
2. Connect it to the project (Production, and Preview if you use preview deployments). Vercel adds `DATABASE_URL` (through Neon's connection pooler) and `DATABASE_URL_UNPOOLED` (direct connection).

Nothing to do for PostGIS: the first migration runs `CREATE EXTENSION postgis`.

If you prefer to create the database on [neon.tech](https://neon.tech) yourself, add `DATABASE_URL` (pooled string, host ending in `-pooler`) and `DATABASE_URL_UNPOOLED` (direct string) by hand in **Settings → Environment Variables**.

### 3. Add photo storage (Vercel Blob)

**Storage → Create → Blob**, access **Public**, then connect it to the project. Price-label photos and product photos are public by design; the API strips their EXIF data (phone GPS position included) and shrinks them before storing.

Check that **Settings → Environment Variables** now lists `BLOB_READ_WRITE_TOKEN`. If it does not, create a read-write token in the Blob store's settings and add it under that name.

Receipt photos are never stored online: only the text read from them and the prices you publish.

### 4. Redeploy and check

**Deployments → latest → Redeploy.** During the build, `python -m app.migrate --deploy` brings the Neon schema up to date (production only; preview deployments leave the database alone unless `MIGRATE_ON_BUILD=true`). The log ends with `[migrate] Base à jour (révision …)`.

Open `https://<your-project>.vercel.app/health`:

```json
{"status": "ok", "hosting": "vercel", "photos": "vercel_blob", "receipts": "ocrspace",
 "database": "ok", "postgis": "3.x", "schema": "ok", "version": "0.12.0"}
```

`/docs` (API reference) and `/dashboard` stay open; the dashboard asks for the access key once.

### 5. Nightly prices (GitHub Actions)

The full Open Prices export is too big for a serverless function, so GitHub Actions imports it every night (free for public repositories).

1. GitHub → repository **Settings → Secrets and variables → Actions → New repository secret**: `DATABASE_URL` = the **direct** Neon connection string (the value of `DATABASE_URL_UNPOOLED` in Vercel, or Neon console → Connect with pooling off).
2. **Actions → Database → Run workflow → `import`** for the first import (a few minutes). It then runs every night at 2:17 UTC.

The same workflow can apply migrations by hand (`migrate`). GitHub pauses scheduled workflows of public repositories after 60 days without a commit; the Actions tab shows a button to turn them back on.

### 6. Point the app at the API

In `mobile/.env`:

```bash
EXPO_PUBLIC_API_URL=https://<your-project>.vercel.app
EXPO_PUBLIC_API_KEY=<the APP_API_KEY value>
```

or, without rebuilding, in the app: **Moi → Serveur → Modifier**, then *Tester et enregistrer*. Without `EXPO_PUBLIC_API_URL`, the app uses `DEFAULT_API_URL` from `mobile/src/config.ts`.

### 7. Web app (optional)

A phone without a store build (an iPhone without an Apple Developer account, a friend's phone) can use the web version: same code, served as a static site by a second Vercel project. Live: https://pricer.selim.ovh.

1. Vercel → **Add New → Project** → the same repository, **Root Directory `mobile`**. Everything else comes from `mobile/vercel.json` (build `npm run build:web`, output `dist`).
2. Deploy and open the address on the phone. On first launch the app asks for the access key; on an iPhone it first explains how to install it (Safari 26: **⋯ → Share → Add to Home Screen**; older versions: **Share → Add to Home Screen**), because the home-screen app keeps its own storage, separate from Safari. Android browsers get an **Install** button on the home screen.

Do not put `EXPO_PUBLIC_API_KEY` in this project: everything in a web build is public, so the key would be readable by anyone who opens the site. Each person enters it once in the app.

**Custom domain.** Vercel → the web project → **Settings → Domains → Add** `pricer.your-domain.com`, then at the DNS provider a `CNAME` record `pricer` → the target Vercel shows. On Cloudflare, keep it **DNS only** (grey cloud) so Vercel can issue the certificate. Link previews (WhatsApp, iMessage) use the project's production domain (`VERCEL_PROJECT_PRODUCTION_URL`, the shortest custom domain); set `SITE_URL` in the project to force another one.

**What the build does** (`scripts/build-web.mjs`):

- copies the ZXing WebAssembly reader into `public/`, so the site serves it itself instead of a CDN;
- exports the app with Expo (react-native-web);
- writes the site address into the link-preview tags of `index.html` (Open Graph, `og-image.png`);
- generates a service worker with Workbox: the app itself (code, fonts, icons, barcode reader, 2.7 MB) is kept on the phone, API reads go to the network first and fall back after 6 s to the last answer (kept 7 days; searches around a position are grouped by ~1 km cells), product photos are cached for 30 days. A new deployment does not replace the running version: the app shows *Une nouvelle version de Pricer est prête* with an update button.

**How the web version behaves**

- *Scanner*: the browser's `BarcodeDetector` when it exists (Chrome on Android), otherwise ZXing in WebAssembly (Safari), on a band across the middle of the HD video, about 6 times a second. The torch button only appears when the camera supports it.
- *Photos*: the phone's own camera app, at full resolution, through a file input (`capture` for price labels). The browser shrinks the picture (1,200 to 2,200 px depending on its use), turns it upright and re-encodes it, which also strips its metadata, before sending.
- *Offline*: the app starts without network and shows the last prices viewed. A price reported without network is kept on the phone (up to 20, with its photo when storage allows) and sent automatically when the network comes back, with the time it was seen in the store (accepted up to 72 h later) and an identifier so a retry never creates a duplicate.
- *Location*: when it is refused, the app asks for a city or postcode (IGN Géoplateforme geocoder, called from the phone); the GPS position is shown as a city name.
- *Back button*: the browser's back button (or Android's back gesture) closes the open sheet or screen instead of leaving the app.
- *Anti-gaspi*: short-dated products reported with the "Date courte" promotion appear on the home screen, on a dedicated page and on store pages, with the discount, the photo of the sticker, the on-site check, confirmations and the reporter's reliability. They stay 48 h after the last "toujours là" and disappear as soon as someone (or their author) says "plus là". They never count as the store's regular price.
- *Errors*: crashes and unexpected errors are sent to `POST /client-errors` (20 an hour per device, kept 30 days) and listed in `/dashboard` under *Erreurs de l'app*.

Tests: `python e2e/webapp_test.py` runs the production build in Chrome with a fake camera, a mocked API and a mocked geocoder (about 90 checks, also run by CI). Each project only redeploys when its own folder changes (`ignoreCommand` in both `vercel.json` files).

### Countries, currencies and languages

Nothing to configure. Migration `0009` (applied by the build) adds each store's country and each price's currency:

- every existing price is in euros (the app only ran in France, and Open Prices prices in other currencies used to be skipped);
- stores already imported in Île-de-France are marked `FR`; the others get their country the next time their area is imported from OpenStreetMap (every 30 days, `OSM_AREA_REFRESH_DAYS`) or when Open Prices mentions them. Until then they count in euros, as before.

New stores get the country they are in from OpenStreetMap boundaries, in the same Overpass request as the stores themselves, so a search near a border gives each store its own country. A price is recorded in its store's currency, and comparisons use the currency of the nearest store whose country is known.

The app searches towns with Photon (photon.komoot.io, OpenStreetMap data, worldwide) and the IGN Géoplateforme (French postcodes), both called directly from the phone. It sends its language in `Accept-Language` (`fr` or `en`): API messages come back in that language, French without the header.

The country → currency table comes from CLDR; to regenerate it after a currency change: `pip install babel`, then `python scripts/gen_currencies.py app/services/currency_data.py` in `backend/` (recent changes CLDR does not know yet go in `OVERRIDES`).

### Moving an existing home-server database (optional)

Online data fills up by itself (OpenStreetMap stores on first visit, Open Prices every night), so starting fresh is fine. To keep your own observations, lists and receipts, copy the database into the still empty Neon database: after step 2, before the redeploy of step 4. From the PC, with Docker running:

```powershell
docker compose exec api python -m app.jobs.purge --online   # old personal-test data, not needed online
$env:NEON_URL = "<value of DATABASE_URL_UNPOOLED>"
docker compose exec -T -e NEON_URL=$env:NEON_URL db sh -c 'pg_dump -U grocery --no-owner --no-privileges grocery | psql "$NEON_URL"'
```

The redeploy then finds the schema already up to date.

Photos taken on the home server stay on its disk: those prices keep their "photo attached" status, but the pictures themselves are not shown online.

### Free tier limits (November 2026)

- **Neon Free**: 1 GB of storage and 100 compute-hours per project per month. The database sleeps after 5 minutes without requests; the first request after a pause takes about a second, and the app retries automatically.
- **Vercel Hobby**: request bodies are capped at 4.5 MB (the app shrinks photos to a few hundred kB before sending), functions run up to 300 s.
- **Vercel Blob (Hobby)**: free within its usage limits; past them the store is paused until the next period.
- **OCR.space Free**: 25,000 requests per month, 500 per day per IP address, 1 MB per image (the API compresses receipts to fit).

### Troubleshooting

| What you see | What to do |
|---|---|
| `/health` → `"database": "error"` | The Neon database is not connected: Storage tab, then redeploy. |
| `/health` → `"database": "invalid_url"`, or the build says `DATABASE_URL n'est pas une chaîne de connexion PostgreSQL complète` | Only part of the connection string was pasted (often just the password). Paste the whole `postgresql://…` string from Neon → Connect (if the copy button does nothing, select the text by hand), then redeploy. |
| No stores around a point, `"osm_import": "failed"` | The public Overpass servers are busy or block the host. The function logs (`[osm]`) show each server tried; set `OVERPASS_URLS` to other mirrors if needed. |
| `/health` → `"schema": "migration_needed"` | Redeploy, or Actions → Database → Run workflow → `migrate`. |
| App: "la clé d'accès est refusée" | Same value in Vercel (`APP_API_KEY`) and in the app (`.env` or Moi → Serveur). |
| Photo upload → `photos_disabled` | Connect a **public** Blob store, then redeploy. |
| Photo upload → `storage_error` | The function logs say why: usually a private store, or no `BLOB_READ_WRITE_TOKEN` (step 3). |
| Receipt → `ocr_unavailable` | Add `OCR_SPACE_API_KEY`, then redeploy. |
| Build fails during `python -m app.migrate --deploy` | The log says why. Unreachable database: check the Neon connection, or set `MIGRATE_ON_BUILD=false` and run the `migrate` workflow. `ModuleNotFoundError`: remove the `[tool.vercel.scripts]` section from `backend/pyproject.toml` and migrate with the workflow. |

---

## Home server (Docker)

The API runs permanently on a desktop PC and is reachable from the phone anywhere (4G) at a fixed address such as `https://api.your-domain.com`.

```text
Phone (4G / Wi-Fi) ──► https://api.your-domain.com ──► Cloudflare ──► tunnel ──► desktop PC
                                                                                   ├─ api      (FastAPI)
                                                                                   ├─ db       (PostgreSQL + PostGIS)
                                                                                   ├─ worker   (nightly imports)
                                                                                   └─ backup   (nightly dump)
```

No port needs to be opened on the router: the tunnel goes out from the PC to Cloudflare.

### 1. Prepare the PC (Windows)

1. Install Git and Docker Desktop.
2. Docker Desktop → Settings → General: tick **Start Docker Desktop when you sign in to your computer**.
3. Windows Settings → System → Power: sleep **Never** when plugged in. The screen may turn off, the PC may not.
4. After a reboot (Windows updates), sign in again so that Docker starts; the containers then restart on their own.

```powershell
git clone https://github.com/Selimcc/Pricer.git
cd Pricer
copy .env.example .env      # set APP_API_KEY (same value as mobile/.env)
docker compose up -d --build
docker compose logs -f worker   # the first Open Prices import starts right away
```

Demo stores and prices are off by default (`SEED_DEMO=false`). To remove an old demo: `docker compose exec api python -m app.jobs.purge --demo`.

To move an existing database from another machine: `cmd /c "docker compose exec -T db pg_dump -U grocery grocery > pricer.sql"` on the old one, then on the new one, before the first full start: `docker compose up -d db`, `cmd /c "docker compose exec -T db psql -U grocery -d grocery < pricer.sql"`, `docker compose up -d --build`.

### 2. Move the domain's DNS to Cloudflare

Cloudflare must manage the domain's DNS to create `api.your-domain.com`. The domain stays with its registrar; only the DNS zone moves. It is free.

1. At the registrar, write down the current DNS zone.
2. Disable DNSSEC if it is active and wait for confirmation, otherwise the domain becomes unreachable during the switch.
3. Create a Cloudflare account, *Add a domain*, **Free** plan. Cloudflare imports the existing records.
4. Compare with the zone noted in step 1: every A, AAAA, CNAME, MX and TXT record must be there.
5. For an existing website's records, set the cloud to **grey (DNS only)** so the site behaves exactly as before.
6. At the registrar, replace the name servers with the two given by Cloudflare.
7. Wait for Cloudflare's "domain active" email (minutes to 24 h) and check that the website still loads.

### 3. Named tunnel: the fixed address

1. Cloudflare → **Zero Trust** → Networks → **Tunnels** → *Create a tunnel*, type *Cloudflared*, name `pricer`.
2. Choose **Docker** and copy the token (the long string after `--token`). Do not run their command.
3. Add a public hostname: subdomain `api`, your domain, service `HTTP` → `api:8000`.
4. In `.env`: `CLOUDFLARE_TUNNEL_TOKEN=<token>`, then:

```powershell
docker compose --profile server up -d
docker compose stop tunnel          # the temporary quick tunnel is no longer needed
curl.exe https://api.your-domain.com/health
```

5. In the app: **Moi → Serveur → Modifier** → `https://api.your-domain.com` and the access key → test and save.

The `server` profile also enables backups: one `backups/pricer-YYYY-MM-DD.sql.gz` per night, 14 days kept. Requests coming through the tunnel must carry the access key; the home Wi-Fi does not need it.

### 4. Prices

The worker imports every recent price in the `IMPORT_BBOX` area (Île-de-France by default) from the Open Prices export each night, then completes imported product sheets from Open Food Facts. By hand:

```powershell
docker compose exec api python -m app.jobs.open_prices_import
```

### 5. The app on the phone without the laptop

Expo Go loads the app's code from Metro (`npx expo start`). Away from the Wi-Fi, Metro must be reachable: run it on the server in tunnel mode (`cd mobile`, then `npx expo start --tunnel`), or, with an Apple Developer account, install a real build through TestFlight and update it with EAS Update.

### Useful commands

```powershell
docker compose ps                         # what is running
docker compose logs -f api worker         # logs
git pull ; docker compose up -d --build   # update the server
```

---

## Configuration reference

All settings are environment variables (Vercel: Settings → Environment Variables; Docker: `.env` and `docker-compose.yml`).

| Variable | Default | Meaning |
|---|---|---|
| `DATABASE_URL` | local Docker database | PostgreSQL URL; `postgres://` and `postgresql://` forms are accepted. On Neon, the pooled string. |
| `DATABASE_URL_UNPOOLED` | — | Direct connection, used for migrations (filled in by the Neon integration). |
| `APP_API_KEY` | empty (open API) | Access key expected in `X-Pricer-Key`. |
| `REQUIRE_API_KEY` | auto | `true`: key required on every request; auto = everywhere on Vercel, tunnel only at home. |
| `STORAGE_BACKEND` | auto | `vercel_blob`, `local` or `none`; auto = Blob when a store is connected, disk at home. |
| `OCR_ENGINE` | auto | `tesseract`, `ocrspace` or `off`; auto = Tesseract if installed, else OCR.space if a key is set. |
| `OCR_SPACE_API_KEY` | — | Free key from ocr.space. |
| `MIGRATE_ON_BUILD` | production only | Force (`true`) or skip (`false`) the migration during Vercel builds. |
| `SEED_DEMO` | `false` | Fictional demo stores and prices in central Paris. |
| `IMPORT_BBOX` | Île-de-France | Area of the nightly Open Prices import (`lat_min,lon_min,lat_max,lon_max`). |
| `OVERPASS_URLS` | auto | OpenStreetMap store servers, tried in order (comma-separated). Auto: the dresel.systems and private.coffee mirrors (both in the EU) on Vercel, a server that just failed being tried last for 10 minutes (overpass-api.de blocks part of AWS), overpass-api.de first at home. |
| `PRICE_MAX_AGE_DAYS` | `120` | Oldest price shown as current. |
| `SHOW_ONLINE_PRICES` | `true` | Show the prices read on retailers' websites by the weekly shopping task (`/import` page of the web app), labelled with the website ("carrefour.fr price"). `false` hides them; `python -m app.jobs.purge --online` deletes them. |
| `MAX_CONTRIBUTIONS_PER_HOUR` / `MAX_RECEIPTS_PER_HOUR` | `40` / `20` | Per-device limits, counted in the database. |
| `OFFLINE_MAX_AGE_HOURS` | `72` | Oldest price accepted from an offline report (`observed_at`). |
| `DEALS_MAX_AGE_HOURS` | `48` | How long an anti-waste deal stays visible after its report or its last confirmation. |
| `MAX_CLIENT_ERRORS_PER_HOUR` / `CLIENT_ERRORS_KEEP_DAYS` | `20` / `30` | App error reports: per-device limit, retention (nightly cleanup). |
| `SITE_URL` (web project) | production domain | Address written into the web app's link-preview tags. |
