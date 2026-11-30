export const APP_NAME = "Pricer"; // i18n-ignore

/** API en ligne (Vercel + Neon). */
export const DEFAULT_API_URL = "https://pricer-nine.vercel.app";

/**
 * Adresse de l'API : par défaut l'API en ligne ; serveur maison, l'adresse Wi-Fi du PC ou celle
 * du tunnel (EXPO_PUBLIC_API_URL). Modifiable ensuite dans l'onglet Moi.
 */
export const API_URL = (process.env.EXPO_PUBLIC_API_URL || DEFAULT_API_URL).replace(/\/$/, "");

/** Clé d'accès de l'API (même valeur que APP_API_KEY côté serveur). */
export const API_KEY = process.env.EXPO_PUBLIC_API_KEY ?? "";

/** Forcer la position de démo (Paris centre) : EXPO_PUBLIC_DEMO_LOCATION=true */
export const FORCE_DEMO_LOCATION = process.env.EXPO_PUBLIC_DEMO_LOCATION === "true";

export const DEMO_COORDS = { latitude: 48.8566, longitude: 2.3522 };

/** Rayon de recherche des prix autour de l'utilisateur */
export const SEARCH_RADIUS_KM = 10;
/** Rayon des magasins proposés quand on relève un prix */
export const CONTRIBUTE_RADIUS_KM = 3;
