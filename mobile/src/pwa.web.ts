/**
 * Version web : service worker (généré au build par scripts/build-web.mjs).
 *
 * Il garde l'app elle-même (code, polices, icônes, lecteur de codes-barres) et les dernières
 * réponses de l'API : l'app démarre sans réseau et montre les derniers prix consultés.
 * Quand une nouvelle version est en ligne, elle attend : l'app propose de l'installer plutôt
 * que de changer sous les doigts de l'utilisateur.
 */
let waiting: ServiceWorker | null = null;

export function registerServiceWorker(onUpdateReady: () => void) {
  if (process.env.NODE_ENV !== "production" || typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;

  const register = async () => {
    try {
      const registration = await navigator.serviceWorker.register("/sw.js");
      const offer = (worker: ServiceWorker | null) => {
        if (worker && navigator.serviceWorker.controller) {
          waiting = worker;
          onUpdateReady();
        }
      };
      offer(registration.waiting);
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        worker?.addEventListener("statechange", () => {
          if (worker.state === "installed") offer(worker);
        });
      });
      // Retour sur l'app (écran d'accueil) : on regarde s'il existe une version plus récente.
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") registration.update().catch(() => {});
      });
    } catch {
      // Pas de service worker (navigation privée…) : l'app marche quand même, en ligne.
    }
  };

  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (waiting && !reloading) {
      reloading = true;
      window.location.reload();
    }
  });

  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

/** Installe la version en attente : le service worker prend la main et la page se recharge. */
export function applyUpdate() {
  waiting?.postMessage({ type: "SKIP_WAITING" });
}

/* ---- Installation (Android, Chrome, Edge) ------------------------------------------------
 * Ces navigateurs proposent d'installer le site comme une app : l'événement arrive tôt,
 * souvent avant que l'app ne soit affichée, on le garde pour le bouton « Installer ».
 * Safari (iPhone) n'a pas d'équivalent : l'app explique le menu Partager. */

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };

let installPrompt: InstallPromptEvent | null = null;
const installListeners = new Set<(available: boolean) => void>();

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event as InstallPromptEvent;
    installListeners.forEach((listener) => listener(true));
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    installListeners.forEach((listener) => listener(false));
  });
}

export function canPromptInstall(): boolean {
  return installPrompt !== null;
}

export function onInstallPromptChange(listener: (available: boolean) => void): () => void {
  installListeners.add(listener);
  return () => installListeners.delete(listener);
}

export async function promptInstall(): Promise<boolean> {
  if (!installPrompt) return false;
  const prompt = installPrompt;
  installPrompt = null;
  await prompt.prompt();
  const { outcome } = await prompt.userChoice;
  installListeners.forEach((listener) => listener(false));
  return outcome === "accepted";
}
