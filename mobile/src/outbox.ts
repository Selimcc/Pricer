/**
 * Relevés de prix faits sans réseau, en attente d'envoi.
 *
 * En magasin, le réseau tombe souvent. Plutôt que de perdre le relevé, l'app le garde ici
 * (avec sa photo et l'heure du relevé) et l'envoie dès que possible. Chaque relevé porte un
 * identifiant tiré par l'app (client_ref) : si un envoi est rejoué, le serveur ne crée pas
 * de doublon.
 */
import AsyncStorage from "@react-native-async-storage/async-storage";

import { ApiError, api, isNetworkError, type ObservationInput } from "./api";
import { t } from "./i18n";

const KEY = "pricer.outbox";
const MAX_ITEMS = 20;

export type PendingObservation = {
  ref: string;
  /** Moment du relevé en magasin (ISO 8601) */
  observedAt: string;
  input: Omit<ObservationInput, "observed_at" | "client_ref">;
  photo: string | null;
  /** Relevé déjà reçu par le serveur, seule la photo reste à envoyer */
  postedId?: number;
  productName: string;
  storeName: string;
};

export type FlushResult = {
  sent: PendingObservation[];
  rejected: { item: PendingObservation; message: string }[];
  remaining: number;
};

const isTemporary = (e: unknown) =>
  e instanceof ApiError && (e.status >= 500 || e.status === 429 || ["api_key_required", "rate_limited"].includes(e.code));

/** Identifiant de relevé (client_ref) : 8 à 48 caractères parmi lettres, chiffres, - et _. */
export const newRef = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

let cache: PendingObservation[] | null = null;
const listeners = new Set<(count: number) => void>();
let running: Promise<FlushResult> | null = null;

async function read(): Promise<PendingObservation[]> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    cache = raw ? (JSON.parse(raw) as PendingObservation[]) : [];
  } catch {
    cache = [];
  }
  return cache;
}

/** Enregistre la file. Si la mémoire du navigateur est pleine, les photos les plus anciennes sautent. */
async function write(items: PendingObservation[]): Promise<{ photosDropped: boolean }> {
  let photosDropped = false;
  let current = items;
  for (;;) {
    try {
      await AsyncStorage.setItem(KEY, JSON.stringify(current));
      break;
    } catch (e) {
      const index = current.findIndex((i) => i.photo);
      if (index === -1) throw e;
      current = current.map((item, i) => (i === index ? { ...item, photo: null } : item));
      photosDropped = true;
    }
  }
  cache = current;
  listeners.forEach((listener) => listener(current.length));
  return { photosDropped };
}

export async function pendingCount(): Promise<number> {
  return (await read()).length;
}

export function onOutboxChange(listener: (count: number) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Garde un relevé pour plus tard. */
export async function enqueue(item: PendingObservation): Promise<{ photosDropped: boolean }> {
  const items = [...(await read()).filter((i) => i.ref !== item.ref), item].slice(-MAX_ITEMS);
  return write(items);
}

/** Envoie les relevés en attente, du plus ancien au plus récent ; s'arrête au premier souci réseau. */
export function flushOutbox(): Promise<FlushResult> {
  if (!running) {
    running = (async () => {
      const result: FlushResult = { sent: [], rejected: [], remaining: 0 };
      let items = [...(await read())];
      for (const item of [...items]) {
        try {
          let id = item.postedId;
          if (id === undefined) {
            const posted = await api.createObservation({ ...item.input, observed_at: item.observedAt, client_ref: item.ref });
            id = posted.id;
            items = items.map((i) => (i.ref === item.ref ? { ...i, postedId: id } : i));
            await write(items);
          }
          if (item.photo) {
            try {
              await api.uploadProof(id, item.input.user_id, item.photo);
            } catch (e) {
              if (isNetworkError(e)) throw e;
              // Photo refusée (illisible…) : le prix, lui, est publié.
            }
          }
          items = items.filter((i) => i.ref !== item.ref);
          await write(items);
          result.sent.push(item);
        } catch (e) {
          // Toujours pas de réseau, serveur en panne, clé refusée, trop d'envois d'un coup :
          // on réessaiera plus tard.
          if (isNetworkError(e) || isTemporary(e)) break;
          // Relevé refusé (trop ancien, magasin trop loin…) : inutile de le renvoyer.
          items = items.filter((i) => i.ref !== item.ref);
          await write(items);
          result.rejected.push({ item, message: e instanceof Error ? e.message : t("Relevé refusé.") });
        }
      }
      result.remaining = items.length;
      return result;
    })().finally(() => {
      running = null;
    });
  }
  return running;
}
