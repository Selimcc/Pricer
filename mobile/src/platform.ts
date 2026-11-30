import { Platform } from "react-native";

import { expo } from "../app.json";

export const APP_VERSION = expo.version;

export const isWeb = Platform.OS === "web";

type IosNavigator = Navigator & { standalone?: boolean };

/** App ouverte depuis l'écran d'accueil (plein écran), pas dans un onglet du navigateur. */
export function isStandalone(): boolean {
  if (!isWeb || typeof window === "undefined") return false;
  return (
    (navigator as IosNavigator).standalone === true ||
    (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches) // i18n-ignore
  );
}

/** iPhone ou iPad, dans Safari ou un autre navigateur (tous passent par WebKit). */
export function isIosWeb(): boolean {
  if (!isWeb || typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  // Les iPad récents se présentent comme un Mac : on les reconnaît à l'écran tactile.
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/**
 * Navigateur de l'iPhone, pour expliquer l'installation : Safari 26 et plus range le bouton
 * Partager dans le menu « ⋯ ». Safari annonce toujours iOS 18 dans son identifiant : seule
 * sa propre version (« Version/26.1 ») est fiable.
 */
export function iosBrowser(): { safari: boolean; version: number | null } {
  if (!isIosWeb()) return { safari: false, version: null };
  const ua = navigator.userAgent;
  if (/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua)) return { safari: false, version: null };
  const match = ua.match(/Version\/(\d+)/);
  return { safari: true, version: match ? Number(match[1]) : null };
}

/** Peut-on proposer « Ajouter à l'écran d'accueil » ? (iPhone, pas encore installée) */
export function canSuggestInstall(): boolean {
  return isIosWeb() && !isStandalone();
}
