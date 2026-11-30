/**
 * Lecture des codes-barres dans le navigateur (version web, iPhone compris).
 *
 * expo-camera utilise l'API BarcodeDetector du navigateur. Safari ne l'active pas : expo-camera
 * charge alors à la place ZXing compilé en WebAssembly (paquet barcode-detector). Ce fichier .wasm
 * d'environ 1 Mo est servi par le site lui-même (copié dans public/ au build par
 * scripts/copy-zxing-wasm.mjs) plutôt que par le CDN jsDelivr prévu par défaut.
 */
import { setZXingModuleOverrides } from "barcode-detector";

setZXingModuleOverrides({
  locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/${path}` : prefix + path),
});
