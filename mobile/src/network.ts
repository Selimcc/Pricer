import { useEffect, useState } from "react";

import { isWeb } from "./platform";

/**
 * Connexion à Internet, telle que le navigateur la voit. Sur téléphone, on ne le sait qu'en
 * essayant : l'app considère qu'elle est en ligne et réagit aux échecs des requêtes.
 */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (isWeb && typeof navigator !== "undefined" ? navigator.onLine : true));
  useEffect(() => {
    if (!isWeb || typeof window === "undefined") return;
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}
