/**
 * Lecture des codes-barres dans le navigateur (version web, iPhone compris).
 *
 * Safari n'a pas l'API BarcodeDetector : on lit les codes avec ZXing compilé en WebAssembly
 * (paquet barcode-detector). Le fichier .wasm d'environ 1 Mo est servi par le site lui-même
 * (copié dans public/ au build) plutôt que par le CDN jsDelivr prévu par défaut.
 */
import { prepareZXingModule } from "barcode-detector";

// Toujours le même objet : ZXing compare ses réglages pour réutiliser le module déjà chargé.
const OVERRIDES = {
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/${path}` : prefix + path),
};

prepareZXingModule({ overrides: OVERRIDES });

/**
 * Charge le lecteur dès l'ouverture du scanner : le premier code est lu sans attendre.
 * Inutile quand le navigateur lit lui-même les codes-barres (Chrome sur Android).
 */
export function preloadBarcodeReader() {
  if ("BarcodeDetector" in globalThis) return;
  prepareZXingModule({ overrides: OVERRIDES, fireImmediately: true }).catch(() => {});
}
