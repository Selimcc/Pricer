import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Location from "expo-location";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState as NativeAppState } from "react-native";

import { ApiError, api, getApiKey, getBaseUrl, setApiKey, setBaseUrl } from "./api";
import { API_KEY, DEMO_COORDS, FORCE_DEMO_LOCATION } from "./config";
import { reportError, setErrorContext } from "./errors";
import { cityName, type Place } from "./geo";
import { backScreen, pushScreen, replaceScreen, resetScreens, startHistory } from "./history";
import { type Language, type LanguageSetting, language as currentLanguage, setLanguage, t, tn } from "./i18n";
import { useOnline } from "./network";
import { flushOutbox as sendOutbox, onOutboxChange, pendingCount as readPendingCount } from "./outbox";
import { isWeb } from "./platform";
import { applyUpdate as installUpdate, registerServiceWorker } from "./pwa";
import type { Coords, Product } from "./types";

export type Tab = "home" | "list" | "stores" | "me";

export type Route =
  | { name: "scanner"; mode: "lookup" | "list" | "deal" }
  /** intent deal : on arrive pour signaler ce produit à date courte (la feuille de relevé s'ouvre) */
  | { name: "product"; ean: string; intent?: "deal" }
  | { name: "deals" }
  | { name: "store"; id: number }
  | { name: "createProduct"; ean: string }
  | { name: "receipt"; id?: number };

/** gps : position du téléphone ; manual : ville choisie ; demo : Paris centre ; denied : rien de tout ça */
export type LocationMode = "pending" | "gps" | "manual" | "demo" | "denied";

/** ok : clé acceptée ; key_required : il faut une clé ; unreachable : hors ligne ou serveur injoignable */
export type Access = "checking" | "ok" | "key_required" | "unreachable";

export type ServerInfo = { version: string; receipts: boolean; photos: boolean };

type Toast = { id: number; message: string; kind: "info" | "success" | "error" };

type AppState = {
  ready: boolean;
  userId: string;

  coords: Coords;
  locationMode: LocationMode;
  /** Nom de la ville affichée (position GPS ou ville choisie) */
  placeLabel: string | null;
  /** Où l'app cherche les prix : « autour de toi », « autour de Poissy »… */
  around: string;
  refreshLocation: () => Promise<Coords>;
  /** Position GPS du moment, sans changer la ville choisie (relevé de prix en magasin) */
  locateNow: () => Promise<Coords | null>;
  choosePlace: (place: Place) => void;
  switchToGps: () => Promise<boolean>;
  useDemoLocation: boolean;
  setUseDemoLocation: (v: boolean) => void;

  serverUrl: string;
  setServerUrl: (url: string | null) => void;
  /** Clé d'accès saisie dans l'app (sinon celle du .env) */
  apiKey: string;
  setApiKeyOverride: (key: string | null) => void;
  access: Access;
  server: ServerInfo | null;
  checkServer: () => Promise<Access>;

  online: boolean;
  pendingCount: number;
  flushOutbox: () => Promise<void>;
  updateReady: boolean;
  applyUpdate: () => void;

  tab: Tab;
  setTab: (t: Tab) => void;
  stack: Route[];
  push: (r: Route) => void;
  pop: () => void;
  replace: (r: Route) => void;

  toast: Toast | null;
  showToast: (message: string, kind?: Toast["kind"]) => void;

  recent: Product[];
  rememberProduct: (p: Product) => void;

  listVersion: number;
  bumpList: () => void;

  /** Langue de l'app ; le réglage « auto » suit celle du téléphone */
  language: Language;
  languageSetting: LanguageSetting;
  setLanguageSetting: (v: LanguageSetting) => void;
};

const Ctx = createContext<AppState | null>(null);

const KEYS = {
  user: "pricer.userId",
  recent: "pricer.recent",
  demo: "pricer.demoLocation",
  server: "pricer.serverUrl",
  apiKey: "pricer.apiKey",
  place: "pricer.place",
  language: "pricer.language",
};

const newUserId = () => `u-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

const routeName = (r: Route | undefined, tab: Tab) =>
  !r ? `tab:${tab}` : "ean" in r ? `${r.name}/${r.ean}` : "id" in r && r.id ? `${r.name}/${r.id}` : r.name;

/** Position GPS, ou null si refusée ou indisponible. */
async function gpsPosition(onFirstFix?: (c: Coords) => void): Promise<Coords | null> {
  const perm = await Location.requestForegroundPermissionsAsync();
  if (perm.status !== "granted") return null;
  const last = await Location.getLastKnownPositionAsync({ maxAge: 120000 });
  if (last) onFirstFix?.({ latitude: last.coords.latitude, longitude: last.coords.longitude });
  const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
  return { latitude: pos.coords.latitude, longitude: pos.coords.longitude };
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [userId, setUserId] = useState("");
  const [coords, setCoords] = useState<Coords>(DEMO_COORDS);
  const [locationMode, setLocationMode] = useState<LocationMode>("pending");
  const [manualPlace, setManualPlace] = useState<Place | null>(null);
  const [gpsCity, setGpsCity] = useState<string | null>(null);
  const [useDemoLocation, setDemo] = useState(FORCE_DEMO_LOCATION);
  const [tab, setTabState] = useState<Tab>("home");
  const [serverUrl, setServer] = useState(getBaseUrl());
  const [apiKey, setKey] = useState(getApiKey());
  const [access, setAccess] = useState<Access>("checking");
  const [server, setServerInfo] = useState<ServerInfo | null>(null);
  const [stack, setStack] = useState<Route[]>([]);
  const [toast, setToast] = useState<Toast | null>(null);
  const [recent, setRecent] = useState<Product[]>([]);
  const [listVersion, setListVersion] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);
  const [updateReady, setUpdateReady] = useState(false);
  const [language, setLanguageState] = useState<Language>(currentLanguage());
  const [languageSetting, setLanguageSettingState] = useState<LanguageSetting>("auto");
  const online = useOnline();
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stackRef = useRef(stack);
  stackRef.current = stack;

  // Identité anonyme de l'appareil + préférences
  useEffect(() => {
    (async () => {
      try {
        let id = await AsyncStorage.getItem(KEYS.user);
        if (!id) {
          id = newUserId();
          await AsyncStorage.setItem(KEYS.user, id);
        }
        setUserId(id);
        const savedLanguage = await AsyncStorage.getItem(KEYS.language);
        if (savedLanguage === "fr" || savedLanguage === "en") {
          setLanguage(savedLanguage);
          setLanguageSettingState(savedLanguage);
        } else {
          setLanguage("auto");
        }
        setLanguageState(currentLanguage());
        const stored = await AsyncStorage.getItem(KEYS.recent);
        if (stored) setRecent(JSON.parse(stored));
        if (!FORCE_DEMO_LOCATION) setDemo((await AsyncStorage.getItem(KEYS.demo)) === "true");
        const place = await AsyncStorage.getItem(KEYS.place);
        if (place) setManualPlace(JSON.parse(place));
        const savedServer = await AsyncStorage.getItem(KEYS.server);
        if (savedServer) {
          setBaseUrl(savedServer);
          setServer(getBaseUrl());
        }
        const key = await AsyncStorage.getItem(KEYS.apiKey);
        if (key) {
          setApiKey(key);
          setKey(getApiKey());
        }
        setPendingCount(await readPendingCount());
      } catch {
        setUserId((current) => current || newUserId());
      } finally {
        setReady(true);
      }
    })();
  }, []);

  useEffect(() => {
    if (userId) setErrorContext({ userId });
  }, [userId]);

  useEffect(() => {
    setErrorContext({ route: routeName(stack[stack.length - 1], tab) });
  }, [stack, tab]);

  // Version web : le bouton « retour » du navigateur ferme l'écran ouvert.
  useEffect(() => startHistory((depth) => setStack((s) => (depth < s.length ? s.slice(0, depth) : s))), []);

  // Version web : service worker, et nouvelle version proposée quand elle est prête.
  useEffect(() => registerServiceWorker(() => setUpdateReady(true)), []);

  // ---- Position --------------------------------------------------------------------------

  const refreshLocation = useCallback(async (): Promise<Coords> => {
    if (useDemoLocation) {
      setCoords(DEMO_COORDS);
      setLocationMode("demo");
      return DEMO_COORDS;
    }
    if (manualPlace) {
      const c = { latitude: manualPlace.latitude, longitude: manualPlace.longitude };
      setCoords(c);
      setLocationMode("manual");
      return c;
    }
    try {
      const c = await gpsPosition((first) => {
        setCoords(first);
        setLocationMode("gps");
      });
      if (!c) {
        setLocationMode("denied");
        return coords;
      }
      setCoords(c);
      setLocationMode("gps");
      return c;
    } catch {
      setLocationMode((m) => (m === "gps" ? m : "denied"));
      return coords;
    }
  }, [useDemoLocation, manualPlace, coords]);

  useEffect(() => {
    if (ready) refreshLocation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, useDemoLocation, manualPlace]);

  const locateNow = useCallback(async (): Promise<Coords | null> => {
    if (useDemoLocation) return null;
    try {
      return await gpsPosition();
    } catch {
      return null;
    }
  }, [useDemoLocation]);

  const choosePlace = useCallback((place: Place) => {
    setManualPlace(place);
    AsyncStorage.setItem(KEYS.place, JSON.stringify(place)).catch(() => {});
  }, []);

  /** Revenir à la position GPS. false si la localisation est refusée. */
  const switchToGps = useCallback(async (): Promise<boolean> => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status !== "granted") return false;
    } catch {
      return false;
    }
    if (manualPlace) {
      setManualPlace(null); // l'effet plus haut relance refreshLocation, depuis le GPS
      AsyncStorage.removeItem(KEYS.place).catch(() => {});
    } else {
      await refreshLocation();
    }
    return true;
  }, [manualPlace, refreshLocation]);

  // Nom de la ville de la position GPS (arrondie : inutile de redemander à chaque pas)
  const cityKey = locationMode === "gps" ? `${coords.latitude.toFixed(2)},${coords.longitude.toFixed(2)}` : "";
  useEffect(() => {
    if (!cityKey) return;
    let cancelled = false;
    cityName(coords).then((name) => !cancelled && setGpsCity(name));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cityKey]);

  const placeLabel =
    locationMode === "manual"
      ? manualPlace?.label ?? null
      : locationMode === "gps"
        ? gpsCity
        : locationMode === "demo"
          ? t("Paris centre (démo)")
          : null;

  // Position inconnue ou position de démo : les prix sont cherchés autour de Paris centre, on le dit.
  const around =
    locationMode === "manual" && manualPlace
      ? t("autour de {place}", { place: manualPlace.label })
      : locationMode === "demo" || locationMode === "denied"
        ? t("autour de Paris centre")
        : t("autour de toi");

  const setUseDemoLocation = useCallback((v: boolean) => {
    setDemo(v);
    AsyncStorage.setItem(KEYS.demo, v ? "true" : "false").catch(() => {});
  }, []);

  // ---- Serveur et accès -----------------------------------------------------------------

  const checkServer = useCallback(async (): Promise<Access> => {
    try {
      const h = await api.health();
      setServerInfo({ version: h.version, receipts: !!h.receipts && h.receipts !== "off", photos: h.photos !== "none" });
    } catch {
      // serveur injoignable : on le saura aussi par /ping
    }
    try {
      await api.ping();
      setAccess("ok");
      return "ok";
    } catch (e) {
      const next: Access = e instanceof ApiError && e.code === "api_key_required" ? "key_required" : "unreachable";
      setAccess(next);
      return next;
    }
  }, []);

  useEffect(() => {
    if (ready) checkServer();
  }, [ready, serverUrl, apiKey, checkServer]);

  // Revenu en ligne alors que le serveur était injoignable : on revérifie.
  useEffect(() => {
    if (ready && online && access === "unreachable") checkServer();
  }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  const setServerUrl = useCallback((url: string | null) => {
    setBaseUrl(url);
    setServer(getBaseUrl());
    if (url && url.trim()) AsyncStorage.setItem(KEYS.server, getBaseUrl()).catch(() => {});
    else AsyncStorage.removeItem(KEYS.server).catch(() => {});
  }, []);

  const setApiKeyOverride = useCallback((key: string | null) => {
    setApiKey(key);
    setKey(getApiKey());
    if (key && key.trim() && key.trim() !== API_KEY) AsyncStorage.setItem(KEYS.apiKey, key.trim()).catch(() => {});
    else AsyncStorage.removeItem(KEYS.apiKey).catch(() => {});
  }, []);

  // ---- Messages ---------------------------------------------------------------------------

  const showToast = useCallback((message: string, kind: Toast["kind"] = "info") => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ id: Date.now(), message, kind });
    toastTimer.current = setTimeout(() => setToast(null), kind === "error" ? 5000 : 3200);
  }, []);

  // ---- Relevés en attente (faits hors ligne) ---------------------------------------------

  useEffect(() => onOutboxChange(setPendingCount), []);

  const flushOutbox = useCallback(async () => {
    try {
      const { sent, rejected } = await sendOutbox();
      if (sent.length === 1) {
        showToast(t("Relevé envoyé : {product}, {store}.", { product: sent[0].productName, store: sent[0].storeName }), "success");
      } else if (sent.length > 1) {
        showToast(tn(sent.length, "{n} relevé fait hors ligne est en ligne.", "{n} relevés faits hors ligne sont en ligne."), "success");
      }
      if (rejected.length) {
        showToast(t("Relevé non publié ({product}) : {reason}", { product: rejected[0].item.productName, reason: rejected[0].message }), "error");
      }
    } catch (e) {
      reportError(e);
    }
  }, [showToast]);

  useEffect(() => {
    if (ready && online && access === "ok" && pendingCount > 0) flushOutbox();
  }, [ready, online, access]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!online || access !== "ok" || pendingCount === 0) return;
    const timer = setInterval(flushOutbox, 60_000);
    return () => clearInterval(timer);
  }, [online, access, pendingCount, flushOutbox]);

  useEffect(() => {
    if (isWeb) return;
    const sub = NativeAppState.addEventListener("change", (state) => {
      if (state === "active" && access === "ok") flushOutbox();
    });
    return () => sub.remove();
  }, [access, flushOutbox]);

  // ---- Navigation -------------------------------------------------------------------------

  const push = useCallback((r: Route) => {
    const next = [...stackRef.current, r];
    stackRef.current = next;
    setStack(next);
    pushScreen(next.length);
  }, []);

  const pop = useCallback(() => {
    // Version web : on passe par l'historique, le retour revient par startHistory.
    if (backScreen(stackRef.current.length)) return;
    const next = stackRef.current.slice(0, -1);
    stackRef.current = next;
    setStack(next);
  }, []);

  const replace = useCallback((r: Route) => {
    const next = [...stackRef.current.slice(0, -1), r];
    stackRef.current = next;
    setStack(next);
    replaceScreen(next.length);
  }, []);

  const setTab = useCallback((t: Tab) => {
    resetScreens(stackRef.current.length);
    stackRef.current = [];
    setStack([]);
    setTabState(t);
  }, []);

  const rememberProduct = useCallback((p: Product) => {
    setRecent((prev) => {
      const next = [p, ...prev.filter((x) => x.ean !== p.ean)].slice(0, 8);
      AsyncStorage.setItem(KEYS.recent, JSON.stringify(next)).catch(() => {});
      return next;
    });
  }, []);

  const bumpList = useCallback(() => setListVersion((v) => v + 1), []);

  const setLanguageSetting = useCallback((v: LanguageSetting) => {
    setLanguage(v);
    setLanguageSettingState(v);
    setLanguageState(currentLanguage());
    if (v === "auto") AsyncStorage.removeItem(KEYS.language).catch(() => {});
    else AsyncStorage.setItem(KEYS.language, v).catch(() => {});
  }, []);
  const applyUpdate = useCallback(() => installUpdate(), []);

  const value = useMemo<AppState>(
    () => ({
      ready,
      userId,
      coords,
      locationMode,
      placeLabel,
      around,
      refreshLocation,
      locateNow,
      choosePlace,
      switchToGps,
      useDemoLocation,
      setUseDemoLocation,
      serverUrl,
      setServerUrl,
      apiKey,
      setApiKeyOverride,
      access,
      server,
      checkServer,
      online,
      pendingCount,
      flushOutbox,
      updateReady,
      applyUpdate,
      tab,
      setTab,
      stack,
      push,
      pop,
      replace,
      toast,
      showToast,
      recent,
      rememberProduct,
      listVersion,
      bumpList,
      language,
      languageSetting,
      setLanguageSetting,
    }),
    [ready, userId, coords, locationMode, placeLabel, around, refreshLocation, locateNow, choosePlace, switchToGps, useDemoLocation,
      setUseDemoLocation, serverUrl, setServerUrl, apiKey, setApiKeyOverride, access, server, checkServer, online, pendingCount,
      flushOutbox, updateReady, applyUpdate, tab, setTab, stack, push, pop, replace, toast, showToast, recent, rememberProduct,
      listVersion, bumpList, language, languageSetting, setLanguageSetting],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useApp doit être utilisé dans <AppProvider>");
  return ctx;
}
