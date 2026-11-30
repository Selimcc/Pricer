// Version web : copie le lecteur de codes-barres (ZXing compilé en WebAssembly) dans public/,
// pour que le site le serve lui-même au lieu de le charger depuis un CDN (voir src/webScanner.web.ts).
// On prend le fichier de la version de zxing-wasm qu'utilise barcode-detector : le .wasm doit
// correspondre exactement au code JavaScript qui le charge.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));
const detector = dirname(require.resolve("barcode-detector"));
const wasm = require.resolve("zxing-wasm/reader/zxing_reader.wasm", { paths: [detector] });

mkdirSync(join(root, "public"), { recursive: true });
copyFileSync(wasm, join(root, "public", "zxing_reader.wasm"));
console.log(`[web] lecteur de codes-barres copié : ${wasm} -> public/zxing_reader.wasm`);
