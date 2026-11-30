// Sur téléphone, l'app est installée : pas de service worker ni de mise à jour à proposer.
// La version web est dans pwa.web.ts (choisi automatiquement par Metro).

export function registerServiceWorker(_onUpdateReady: () => void) {}

export function applyUpdate() {}

export function canPromptInstall(): boolean {
  return false;
}

export function onInstallPromptChange(_listener: (available: boolean) => void): () => void {
  return () => {};
}

export async function promptInstall(): Promise<boolean> {
  return false;
}
