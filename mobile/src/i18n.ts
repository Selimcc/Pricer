/**
 * Langue de l'app : français ou anglais.
 *
 * Les phrases sont écrites en français dans le code, entourées de t() ; leur traduction anglaise
 * est dans i18n/en.ts. Par défaut, l'app suit la langue du téléphone (français si elle est en
 * français, anglais sinon) ; on peut la forcer dans Moi → Langue.
 *
 *   t("Prix autour de {place}.", { place: "Genève" })
 *   tn(count, "{n} magasin", "{n} magasins")
 */
import { EN } from "./i18n/en";

export type Language = "fr" | "en";
/** auto : la langue du téléphone */
export type LanguageSetting = "auto" | Language;

type Params = Record<string, string | number | null | undefined>;

/** Langue(s) préférée(s) du téléphone ou du navigateur, ex. « fr-FR », « en-GB », « de-CH ». */
function deviceLocales(): string[] {
  const list: string[] = [];
  const nav = typeof navigator !== "undefined" ? (navigator as Navigator & { languages?: string[] }) : undefined;
  if (nav?.languages?.length) list.push(...nav.languages);
  else if (nav?.language) list.push(nav.language);
  try {
    list.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    // moteur JavaScript sans Intl
  }
  return list.filter(Boolean);
}

/** Français si le téléphone est en français, anglais pour toute autre langue. */
export function deviceLanguage(): Language {
  const first = deviceLocales()[0]?.toLowerCase() ?? "fr";
  return first.startsWith("fr") ? "fr" : "en";
}

let current: Language = deviceLanguage();
let setting: LanguageSetting = "auto";
const listeners = new Set<(lang: Language) => void>();

export const language = () => current;
export const languageSetting = () => setting;

export function setLanguage(next: LanguageSetting) {
  setting = next;
  const lang = next === "auto" ? deviceLanguage() : next;
  if (typeof document !== "undefined") document.documentElement.lang = lang;
  if (lang === current) return;
  current = lang;
  listeners.forEach((fn) => fn(lang));
}

export function onLanguageChange(fn: (lang: Language) => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/**
 * Locale des nombres, des prix et des dates : celle du téléphone si elle est dans la langue
 * de l'app (fr-CH, en-US…), sinon fr-FR ou en-GB.
 */
export function locale(): string {
  const device = deviceLocales().find((l) => l.toLowerCase().startsWith(current));
  return device ?? (current === "fr" ? "fr-FR" : "en-GB");
}

function fill(text: string, params?: Params) {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined || value === null ? match : String(value);
  });
}

/** Phrase dans la langue de l'app. Une phrase sans traduction reste en français. */
export function t(text: string, params?: Params): string {
  return fill(current === "en" ? EN[text] ?? text : text, params);
}

/**
 * Phrase au singulier ou au pluriel selon n (disponible dans la phrase sous le nom {n}).
 * En français, 0 et 1 sont au singulier (« 0 relevé ») ; en anglais, seul 1 l'est.
 */
export function tn(n: number, one: string, other: string, params?: Params): string {
  const singular = current === "fr" ? Math.abs(n) < 2 : Math.abs(n) === 1;
  return t(singular ? one : other, { n: formatNumber(n), ...params });
}

/** 1234.5 -> « 1 234,5 » (fr) ou « 1,234.5 » (en) */
export function formatNumber(n: number, decimals?: number): string {
  try {
    return new Intl.NumberFormat(locale(), decimals === undefined ? undefined : {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(n);
  } catch {
    const text = decimals === undefined ? String(n) : n.toFixed(decimals);
    return current === "fr" ? text.replace(".", ",") : text;
  }
}

/**
 * Marque une phrase à traduire plus tard, à l'affichage (libellés rangés dans des constantes) :
 *   const LEVELS = { high: msg("Fiable") }  …  t(LEVELS.high)
 */
export const msg = (text: string) => text;
