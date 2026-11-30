/**
 * Plantages de l'app, envoyés à l'API (/client-errors) pour être lus dans le tableau de bord.
 * Aucune donnée personnelle : l'identifiant anonyme de l'appareil, l'écran, le message et la
 * pile d'appels. Un rapport qui échoue ne fait jamais planter l'app.
 */
import { Platform } from "react-native";

import { ApiError, api } from "./api";
import { APP_VERSION } from "./platform";

const context = { userId: "", route: "" };
const lastSent = new Map<string, number>();
const MAX_PER_SESSION = 15;
let sentCount = 0;
/** Erreurs du tout début (identifiant de l'appareil pas encore lu) : envoyées dès qu'il l'est. */
let early: { error: unknown; extra?: { componentStack?: string } }[] = [];

export function setErrorContext(next: Partial<typeof context>) {
  Object.assign(context, next);
  if (context.userId && early.length) {
    const waiting = early;
    early = [];
    waiting.forEach(({ error, extra }) => reportError(error, extra));
  }
}

function normalize(error: unknown): Error | null {
  if (error instanceof ApiError) return null; // erreurs prévues, déjà expliquées à l'utilisateur
  if (error instanceof Error) return error;
  if (typeof error === "string") return new Error(error);
  try {
    return new Error(JSON.stringify(error));
  } catch {
    return new Error(String(error));
  }
}

export function reportError(error: unknown, extra?: { componentStack?: string }) {
  try {
    const err = normalize(error);
    if (!err) return;
    if (!context.userId) {
      if (early.length < 5) early.push({ error: err, extra });
      return;
    }
    const message = `${err.name}: ${err.message}`;
    // Erreurs de scripts d'autres sites ou d'extensions du navigateur : rien d'utile à en tirer.
    if (err.message === "Script error." || /extension:\/\//.test(err.stack ?? "")) return;
    const now = Date.now();
    if (sentCount >= MAX_PER_SESSION || now - (lastSent.get(message) ?? 0) < 60_000) return;
    lastSent.set(message, now);
    sentCount += 1;
    const stack = [err.stack, extra?.componentStack].filter(Boolean).join("\n--\n");
    api
      .reportError({
        message: message.slice(0, 2000),
        stack: stack.slice(0, 8000) || undefined,
        route: context.route || undefined,
        platform: Platform.OS === "ios" ? "ios" : Platform.OS === "android" ? "android" : "web",
        app_version: APP_VERSION,
        user_id: context.userId,
      })
      .catch(() => {});
  } catch {
    // jamais d'erreur en rapportant une erreur
  }
}

type ErrorUtilsLike = {
  getGlobalHandler: () => (error: unknown, isFatal?: boolean) => void;
  setGlobalHandler: (handler: (error: unknown, isFatal?: boolean) => void) => void;
};

/** Erreurs qui échappent aux écrans : exceptions non rattrapées, promesses rejetées. */
export function installGlobalErrorHandlers() {
  if (Platform.OS === "web") {
    if (typeof window === "undefined") return;
    window.addEventListener("error", (event) => reportError(event.error ?? event.message));
    window.addEventListener("unhandledrejection", (event) => reportError(event.reason));
    return;
  }
  const utils = (globalThis as { ErrorUtils?: ErrorUtilsLike }).ErrorUtils;
  if (!utils) return;
  const previous = utils.getGlobalHandler();
  utils.setGlobalHandler((error, isFatal) => {
    reportError(error);
    previous(error, isFatal);
  });
}
