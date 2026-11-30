// Version web, build complet (lancé par `npm run build:web`, en local comme sur Vercel) :
// 1. lecteur de codes-barres (ZXing, WebAssembly) copié dans public/ ;
// 2. export Expo (react-native-web) dans dist/ ;
// 3. adresse publique du site dans les balises d'aperçu de lien (index.html) ;
// 4. service worker : l'app démarre sans réseau et garde les dernières réponses de l'API.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { generateSW } from "workbox-build";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run("node", ["scripts/copy-zxing-wasm.mjs"]);
run("npx", ["expo", "export", "--platform", "web"]);

// Adresse du site : SITE_URL si fournie, sinon le domaine de production donné par Vercel au build.
const production = process.env.VERCEL_PROJECT_PRODUCTION_URL;
const site = (process.env.SITE_URL || (production ? `https://${production}` : "")).replace(/\/$/, "");
const indexPath = join(dist, "index.html");
writeFileSync(indexPath, readFileSync(indexPath, "utf8").replaceAll("%SITE_URL%", site));
console.log(`[web] adresse du site : ${site || "(relative)"}`);

const { count, size, warnings } = await generateSW({
  globDirectory: dist,
  // L'app elle-même : page, code, lecteur de codes-barres, icônes, et seulement les polices
  // vraiment utilisées (Ionicons, Barlow) parmi toutes celles qu'exporte Expo.
  globPatterns: [
    "index.html",
    "manifest.json",
    "*.{png,ico,wasm}",
    "_expo/static/**/*.{js,css}",
    "assets/**/{Ionicons,Barlow}*.ttf",
  ],
  globIgnores: ["og-image.png"],
  // Fichiers dont le nom contient déjà une empreinte (code, polices) : pas besoin de révision.
  dontCacheBustURLsMatching: /[.-][0-9a-f]{16,}\./,
  maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
  swDest: join(dist, "sw.js"),
  inlineWorkboxRuntime: true,
  sourcemap: false,
  // Toute adresse de l'app ouvre l'app, sauf les vrais fichiers (image d'aperçu, manifeste…).
  navigateFallback: "/index.html",
  navigateFallbackDenylist: [/\/[^/?]+\.[a-z0-9]+$/i],
  cleanupOutdatedCaches: true,
  clientsClaim: true,
  // Pas de skipWaiting : une nouvelle version attend, l'app propose « Mettre à jour »
  // (message SKIP_WAITING) au lieu de changer sous les doigts de l'utilisateur.
  runtimeCaching: [
    {
      // Lectures de l'API : le réseau d'abord ; sans réponse en 6 s, la dernière réponse connue.
      urlPattern: ({ url, request, sameOrigin }) =>
        !sameOrigin &&
        request.method === "GET" &&
        /^\/(products|stores|deals|observations\/recent|users\/[^/]+\/(list|contributions))/.test(url.pathname),
      handler: "NetworkFirst",
      options: {
        cacheName: "pricer-api",
        networkTimeoutSeconds: 6,
        expiration: { maxEntries: 300, maxAgeSeconds: 7 * 24 * 3600 },
        cacheableResponse: { statuses: [200] },
        plugins: [
          {
            // Recherches autour d'une position : rangées par zone d'environ 1 km, pour retrouver
            // hors ligne les résultats du quartier même si le GPS a bougé de quelques mètres.
            cacheKeyWillBeUsed: async ({ request }) => {
              const url = new URL(request.url);
              for (const key of ["latitude", "longitude"]) {
                const value = url.searchParams.get(key);
                if (value !== null) url.searchParams.set(key, Number(value).toFixed(2));
              }
              return url.href;
            },
          },
        ],
      },
    },
    {
      // Photos des produits et des étiquettes : elles ne changent pas.
      urlPattern: ({ request, sameOrigin }) => !sameOrigin && request.destination === "image",
      handler: "CacheFirst",
      options: {
        cacheName: "pricer-images",
        // Images d'autres sites sans CORS (réponses « opaques ») : comptées large par le navigateur,
        // d'où une limite basse.
        expiration: { maxEntries: 60, maxAgeSeconds: 30 * 24 * 3600, purgeOnQuotaError: true },
        cacheableResponse: { statuses: [0, 200] },
      },
    },
  ],
});
warnings.forEach((w) => console.warn(`[web] ${w}`));
console.log(`[web] service worker : ${count} fichiers gardés hors ligne (${(size / 1024 / 1024).toFixed(1)} Mo)`);
