/**
 * Bouton « retour » du navigateur, pour la version web.
 *
 * Chaque écran ouvert et chaque fenêtre (modale) ajoute une entrée à l'historique du
 * navigateur : « retour » (bouton Android, geste de retour, bouton du navigateur) ferme la
 * fenêtre ou revient à l'écran précédent au lieu de quitter l'app. Sur téléphone, tout est
 * sans effet : Android passe par BackHandler et onRequestClose.
 *
 * history.back() et history.go() sont asynchrones : tant qu'un retour lancé par l'app n'est
 * pas arrivé, les ajouts d'entrées attendent, sinon ils seraient défaits par ce retour.
 */
import { Platform } from "react-native";

const enabled = Platform.OS === "web" && typeof window !== "undefined" && !!window.history?.pushState;

type ScreenState = { pricer: "screen"; depth: number };

let modalSeq = 0;
const openModals: { id: number; close: () => void }[] = [];
let ignoredPops = 0;
let afterPops: (() => void)[] = [];
let settleTimer: ReturnType<typeof setTimeout> | null = null;
let onScreenBack: ((depth: number) => void) | null = null;

function currentDepth(): number | null {
  const state = enabled ? (window.history.state as ScreenState | null) : null;
  return state?.pricer === "screen" ? state.depth : null;
}

function settle() {
  ignoredPops = 0;
  if (settleTimer) clearTimeout(settleTimer);
  settleTimer = null;
  const actions = afterPops;
  afterPops = [];
  actions.forEach((action) => action());
}

/** Lance un retour dont on ne veut pas l'effet (il annule une entrée ajoutée par l'app). */
function silentGo(delta: number) {
  ignoredPops += 1;
  if (settleTimer) clearTimeout(settleTimer);
  // Filet de sécurité : si le navigateur n'émet pas l'événement, on ne bloque pas l'app.
  settleTimer = setTimeout(settle, 1000);
  window.history.go(delta);
}

function whenSettled(action: () => void) {
  if (ignoredPops > 0) afterPops.push(action);
  else action();
}

/** À appeler une fois : la pile d'écrans de l'app suit les retours du navigateur. */
export function startHistory(onBack: (depth: number) => void): () => void {
  if (!enabled) return () => {};
  onScreenBack = onBack;
  window.history.replaceState({ pricer: "screen", depth: 0 } satisfies ScreenState, "");
  const handler = (event: PopStateEvent) => {
    if (ignoredPops > 0) {
      ignoredPops -= 1;
      if (ignoredPops === 0) settle();
      return;
    }
    const modal = openModals.pop();
    if (modal) {
      modal.close();
      return;
    }
    const state = event.state as ScreenState | null;
    onScreenBack?.(state?.pricer === "screen" ? state.depth : 0);
  };
  window.addEventListener("popstate", handler);
  return () => {
    window.removeEventListener("popstate", handler);
    onScreenBack = null;
  };
}

export function pushScreen(depth: number) {
  if (!enabled) return;
  whenSettled(() => window.history.pushState({ pricer: "screen", depth } satisfies ScreenState, ""));
}

export function replaceScreen(depth: number) {
  if (!enabled) return;
  whenSettled(() => window.history.replaceState({ pricer: "screen", depth } satisfies ScreenState, ""));
}

/**
 * Revenir d'un écran en passant par l'historique (le retour arrive ensuite par startHistory).
 * Renvoie false si l'historique ne correspond pas à la pile : l'appelant revient lui-même.
 */
export function backScreen(depth: number): boolean {
  if (!enabled || depth === 0 || ignoredPops > 0 || currentDepth() !== depth) return false;
  window.history.back();
  return true;
}

/** Retour à la racine (changement d'onglet) : efface les entrées des écrans ouverts. */
export function resetScreens(depth: number) {
  if (!enabled || depth <= 0 || ignoredPops > 0 || currentDepth() !== depth) return;
  silentGo(-depth);
}

/**
 * Fenêtre ouverte : ajoute une entrée, et « retour » appellera `close`. Renvoie la fonction à
 * appeler quand la fenêtre se ferme autrement (bouton Fermer…) : elle retire l'entrée.
 */
export function openModalEntry(close: () => void): () => void {
  if (!enabled) return () => {};
  const id = (modalSeq += 1);
  openModals.push({ id, close });
  whenSettled(() => window.history.pushState({ pricer: "modal", id }, ""));
  return () => {
    const index = openModals.findIndex((m) => m.id === id);
    if (index === -1) return; // déjà fermée par « retour »
    openModals.splice(index, 1);
    silentGo(-1);
  };
}
