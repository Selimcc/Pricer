import { Platform } from "react-native";

import { API_KEY, API_URL, CONTRIBUTE_RADIUS_KM, SEARCH_RADIUS_KM } from "./config";
import { language, t } from "./i18n";
import type {
  BasketComparison,
  BasketImportResult,
  Comparison,
  Contributions,
  Coords,
  Deal,
  ListItem,
  ObservationResult,
  Product,
  PriceHistory,
  PromotionType,
  Receipt,
  ReceiptSummary,
  RecentObservation,
  Store,
  StoreDetail,
  VoteResult,
  WatchlistItem,
} from "./types";

/** Erreur lisible par l'utilisateur, avec un code stable pour l'app. */
export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 0) {
    super(message);
    this.name = "ApiError";
  }
}

/** Pas de réseau, ou serveur injoignable : rien à voir avec la demande elle-même. */
export const isNetworkError = (e: unknown) => e instanceof ApiError && (e.code === "network" || e.code === "tunnel_down");

export type ObservationInput = {
  ean: string;
  store_id: number;
  price: string;
  user_id: string;
  latitude?: number;
  longitude?: number;
  is_promotion: boolean;
  promotion_type?: PromotionType | null;
  regular_price?: string | null;
  /** Relevé fait hors ligne : moment du relevé en magasin (ISO 8601). */
  observed_at?: string;
  /** Identifiant tiré par l'app : un envoi rejoué ne crée pas de doublon. */
  client_ref?: string;
};

export type ClientErrorReport = {
  message: string;
  stack?: string;
  route?: string;
  platform: "web" | "ios" | "android";
  app_version?: string;
  user_id: string;
};

/** Adresse du serveur : celle du .env, ou celle saisie dans l'onglet Moi. */
let baseUrl = API_URL;
export const getBaseUrl = () => baseUrl;
export const setBaseUrl = (url: string | null) => {
  baseUrl = (url && url.trim() ? url.trim() : API_URL).replace(/\/$/, "");
};

/** Clé d'accès : celle du .env, ou celle saisie dans l'onglet Moi. */
let apiKey = API_KEY;
export const getApiKey = () => apiKey;
export const setApiKey = (key: string | null) => {
  apiKey = key && key.trim() ? key.trim() : API_KEY;
};

/** Serveur maison : adresse Wi-Fi du PC (http://192.168…) ou tunnel Cloudflare. */
const isHomeServer = (url: string) => url.startsWith("http://") || url.includes("trycloudflare.com");

const TIMEOUT_MS = 30000; // la 1re recherche dans une zone importe les magasins OSM
const RETRY_DELAY_MS = 1500;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function networkError() {
  return new ApiError(
    "network",
    !isHomeServer(baseUrl)
      ? t("Pas de réponse du serveur. Vérifie ta connexion Internet, puis réessaie.")
      : baseUrl.startsWith("https")
        ? t("Serveur injoignable ({url}). Vérifie que le PC et le tunnel tournent, et que l'adresse n'a pas changé.", { url: baseUrl })
        : t("Serveur injoignable ({url}). Vérifie que l'API tourne et que le téléphone est sur le même Wi-Fi que le PC.", { url: baseUrl }),
  );
}

async function send(path: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(apiKey ? { "X-Pricer-Key": apiKey } : {}),
        // Langue des messages du serveur (erreurs, confirmations)
        "Accept-Language": language(),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ajoute une photo au formulaire d'envoi. Sur téléphone, React Native accepte { uri, name, type } ;
 * dans un navigateur, il faut un vrai fichier : on relit la photo (data: ou blob:) en Blob.
 */
async function appendPhoto(form: FormData, uri: string, name: string) {
  if (Platform.OS === "web") {
    const blob = await (await fetch(uri)).blob();
    form.append("file", blob, name);
  } else {
    form.append("file", { uri, name, type: "image/jpeg" } as unknown as Blob);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  // Une lecture (GET) est retentée une fois : réseau mobile qui décroche, base en ligne
  // qui se réveille après quelques minutes sans visite (503).
  const retryable = !init.method || init.method === "GET";
  let response: Response | null = null;
  for (let attempt = 0; attempt < (retryable ? 2 : 1); attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAY_MS);
    const started = Date.now();
    try {
      response = await send(path, init);
    } catch {
      response = null;
      if (Date.now() - started > 10000) break; // délai dépassé : inutile d'attendre encore autant
      continue;
    }
    if (![502, 503, 504].includes(response.status)) break;
  }
  if (!response) throw networkError();

  if (response.status === 204) return undefined as T;
  if (response.status === 530 || (response.status === 502 && isHomeServer(baseUrl))) {
    throw new ApiError("tunnel_down", t("Le tunnel ne répond pas : le PC est peut-être éteint ou l'adresse a changé."), response.status);
  }
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body?.detail;
    if (detail && typeof detail === "object" && "code" in detail) {
      throw new ApiError(detail.code, detail.message, response.status);
    }
    if (response.status === 413) {
      throw new ApiError("image_too_large", t("Photo trop lourde pour être envoyée. Reprends-la un peu plus loin."), 413);
    }
    // Messages génériques du serveur (en anglais) : remplacés par une explication lisible.
    const generic = typeof detail !== "string" || !detail || FRAMEWORK_MESSAGES.test(detail);
    const message = Array.isArray(detail)
      ? t("Certaines informations sont invalides.")
      : !generic
        ? detail
        : response.status >= 500
          ? t("Le serveur a un souci. Réessaie dans un moment.")
          : response.status === 404 || response.status === 405
            ? t("Cette fonction n'existe pas sur ce serveur : il n'est peut-être pas à jour.")
            : t("Le serveur a refusé la demande.");
    throw new ApiError("http_" + response.status, String(message), response.status);
  }
  return body as T;
}

const FRAMEWORK_MESSAGES = /^(Not Found|Method Not Allowed|Internal Server Error|Bad Request|Unauthorized|Forbidden|Unprocessable Entity)$/i;

const qs = (params: Record<string, string | number | undefined | null>) =>
  "?" +
  Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`)
    .join("&");

const at = (c: Coords) => ({ latitude: c.latitude.toFixed(5), longitude: c.longitude.toFixed(5) });

export const api = {
  health: () =>
    request<{ status: string; version: string; hosting?: string; schema?: string; photos?: string; receipts?: string }>(
      "/health",
    ),

  /** Vérifie la clé d'accès (contrairement à /health, cette route la demande). */
  ping: () => request<{ pong: boolean; version: string }>("/ping"),

  product: (ean: string) => request<Product>(`/products/${encodeURIComponent(ean)}`),

  createProduct: (data: { ean: string; name: string; brand?: string; quantity?: string; user_id?: string }) =>
    request<Product>("/products", { method: "POST", body: JSON.stringify(data) }),

  searchProducts: (q: string) => request<Product[]>(`/products/search${qs({ q })}`),

  comparison: (ean: string, coords: Coords, userId: string) =>
    request<Comparison>(
      `/products/${encodeURIComponent(ean)}/comparison${qs({ ...at(coords), radius_km: SEARCH_RADIUS_KM, user_id: userId })}`,
    ),

  /** Historique dans une monnaie : celle de la comparaison affichée (sinon, celle de la plupart des relevés). */
  history: (ean: string, days = 90, currency?: string | null) =>
    request<PriceHistory>(`/products/${encodeURIComponent(ean)}/history${qs({ days, currency })}`),

  nearbyStores: (coords: Coords, radiusKm = CONTRIBUTE_RADIUS_KM) =>
    request<Store[]>(`/stores/nearby${qs({ ...at(coords), radius_km: radiusKm })}`),

  store: (id: number, coords: Coords) => request<StoreDetail>(`/stores/${id}${qs(at(coords))}`),

  createObservation: (data: ObservationInput) =>
    request<ObservationResult>("/observations", { method: "POST", body: JSON.stringify(data) }),

  uploadProof: async (observationId: number, userId: string, photoUri: string) => {
    const form = new FormData();
    form.append("user_id", userId);
    await appendPhoto(form, photoUri, "proof.jpg");
    return request<{ proof_image_url: string }>(`/observations/${observationId}/proof`, { method: "POST", body: form });
  },

  uploadProductImage: async (ean: string, userId: string, photoUri: string) => {
    const form = new FormData();
    form.append("user_id", userId);
    await appendPhoto(form, photoUri, "product.jpg");
    return request<Product>(`/products/${encodeURIComponent(ean)}/image`, { method: "POST", body: form });
  },

  vote: (observationId: number, userId: string, vote: 1 | -1) =>
    request<VoteResult>(`/observations/${observationId}/vote`, {
      method: "POST",
      body: JSON.stringify({ user_id: userId, vote }),
    }),

  list: (userId: string) => request<ListItem[]>(`/users/${userId}/list`),

  addToList: (userId: string, ean: string, quantity = 1) =>
    request<ListItem>(`/users/${userId}/list`, { method: "POST", body: JSON.stringify({ ean, quantity }) }),

  updateListItem: (userId: string, id: number, data: { quantity?: number; checked?: boolean }) =>
    request<ListItem>(`/users/${userId}/list/${id}`, { method: "PATCH", body: JSON.stringify(data) }),

  removeListItem: (userId: string, id: number) =>
    request<void>(`/users/${userId}/list/${id}`, { method: "DELETE" }),

  clearChecked: (userId: string) => request<void>(`/users/${userId}/list`, { method: "DELETE" }),

  compareList: (userId: string, coords: Coords) =>
    request<BasketComparison>(`/users/${userId}/list/comparison${qs({ ...at(coords), radius_km: SEARCH_RADIUS_KM })}`),

  /** Derniers prix ; avec une position, seulement dans les magasins autour. */
  recentObservations: (limit = 6, coords?: Coords) =>
    request<RecentObservation[]>(
      `/observations/recent${qs({ limit, ...(coords ? { ...at(coords), radius_km: SEARCH_RADIUS_KM } : {}) })}`,
    ),

  uploadReceipt: async (userId: string, photoUri: string, coords?: Coords) => {
    const form = new FormData();
    form.append("user_id", userId);
    if (coords) {
      form.append("latitude", String(coords.latitude));
      form.append("longitude", String(coords.longitude));
    }
    await appendPhoto(form, photoUri, "ticket.jpg");
    return request<Receipt>("/receipts", { method: "POST", body: form });
  },

  receipts: (userId: string) => request<ReceiptSummary[]>(`/receipts${qs({ user_id: userId })}`),

  receipt: (id: number, userId: string) => request<Receipt>(`/receipts/${id}${qs({ user_id: userId })}`),

  updateReceipt: (id: number, userId: string, data: { store_id?: number }) =>
    request<Receipt>(`/receipts/${id}`, { method: "PATCH", body: JSON.stringify({ user_id: userId, ...data }) }),

  updateReceiptLine: (
    id: number,
    lineId: number,
    userId: string,
    data: { ean?: string; clear_product?: boolean; status?: "pending" | "ignored" },
  ) =>
    request<Receipt>(`/receipts/${id}/lines/${lineId}`, {
      method: "PATCH",
      body: JSON.stringify({ user_id: userId, ...data }),
    }),

  publishReceipt: (id: number, userId: string) =>
    request<Receipt>(`/receipts/${id}/publish`, { method: "POST", body: JSON.stringify({ user_id: userId }) }),

  contributions: (userId: string) => request<Contributions>(`/users/${userId}/contributions`),

  /** Anti-gaspi : produits à date courte encore là autour d'un point, d'un magasin ou pour un produit. */
  deals: (coords: Coords, opts: { radiusKm?: number; storeId?: number; ean?: string; userId?: string; limit?: number } = {}) =>
    request<Deal[]>(
      `/deals/nearby${qs({
        ...at(coords),
        radius_km: opts.radiusKm,
        store_id: opts.storeId,
        ean: opts.ean,
        user_id: opts.userId,
        limit: opts.limit,
      })}`,
    ),

  /** Prix relevés sur les sites des enseignes pendant les courses (page /import de l'app web). */
  importBasket: (payload: unknown) =>
    request<BasketImportResult>("/imports/basket", { method: "POST", body: JSON.stringify(payload) }),

  /** Produits de la liste de courses de cet appareil à relever aussi sur les sites, par rotation. */
  watchlist: (userId: string, limit?: number) =>
    request<WatchlistItem[]>(`/imports/watchlist${qs({ user_id: userId, ...(limit ? { limit } : {}) })}`),

  reportError: (report: ClientErrorReport) =>
    request<{ stored: boolean }>("/client-errors", { method: "POST", body: JSON.stringify(report) }),
};

/** URL absolue d'une image (les preuves locales sont servies par l'API sous /uploads). */
export const imageUrl = (url?: string | null) => (url && url.startsWith("/") ? `${baseUrl}${url}` : url ?? undefined);
