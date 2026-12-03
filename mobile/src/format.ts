import { formatNumber, language, locale, msg, t, tn } from "./i18n";

/**
 * Prix dans la monnaie du magasin (EUR, CHF, GBP, JPY…), au format de la langue de l'app :
 * « 4,19 € » en français, « €4.19 » en anglais. Une comparaison ne mélange jamais deux monnaies :
 * le serveur répond dans celle de la zone.
 */
export const DEFAULT_CURRENCY = "EUR";

const formatters = new Map<string, Intl.NumberFormat>();

function currencyFormat(currency: string): Intl.NumberFormat | null {
  const key = `${locale()}|${currency}`;
  let nf = formatters.get(key);
  if (!nf) {
    for (const currencyDisplay of ["narrowSymbol", "symbol"] as const) {
      try {
        nf = new Intl.NumberFormat(locale(), { style: "currency", currency, currencyDisplay });
        break;
      } catch {
        // affichage « narrowSymbol » inconnu des vieux moteurs, ou monnaie inconnue
      }
    }
    if (!nf) return null;
    formatters.set(key, nf);
  }
  return nf;
}

/** Décimales d'une monnaie : 2 pour l'euro, 0 pour le yen ou le won. */
export function currencyDigits(currency = DEFAULT_CURRENCY): number {
  return currencyFormat(currency)?.resolvedOptions().maximumFractionDigits ?? 2;
}

/** Symbole court de la monnaie : €, £, $, ¥, CHF… */
export function currencySymbol(currency = DEFAULT_CURRENCY): string {
  try {
    const part = currencyFormat(currency)?.formatToParts(0).find((p) => p.type === "currency");
    if (part?.value) return part.value;
  } catch {
    // formatToParts absent
  }
  return currency === "EUR" ? "€" : currency;
}

/** 4.19 -> { units: "4", decimal: ",", cents: "19", symbol: "€" } (l'étiquette de prix) */
export function priceParts(value: number, currency = DEFAULT_CURRENCY) {
  const digits = currencyDigits(currency);
  const sign = value < 0 ? "-" : "";
  let units = "";
  let cents = "";
  let decimal = language() === "fr" ? "," : ".";
  try {
    const parts = new Intl.NumberFormat(locale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })
      .formatToParts(Math.abs(value));
    units = parts.filter((p) => p.type === "integer" || p.type === "group").map((p) => p.value).join("");
    cents = parts.find((p) => p.type === "fraction")?.value ?? "";
    decimal = parts.find((p) => p.type === "decimal")?.value ?? decimal;
  } catch {
    [units, cents = ""] = Math.abs(value).toFixed(digits).split(".");
  }
  return { units: sign + units, decimal, cents, symbol: currencySymbol(currency) };
}

export function money(n: number, currency = DEFAULT_CURRENCY): string {
  const nf = currencyFormat(currency);
  if (nf) return nf.format(n);
  const text = formatNumber(n, currencyDigits(currency));
  return language() === "fr" ? `${text} ${currencySymbol(currency)}` : `${currencySymbol(currency)}${text}`;
}

/** Prix au kilo, au litre ou à l'unité : « 9,48 €/kg », « CHF 3.20/L ». */
export function perUnit(n: number, unit?: string | null, currency = DEFAULT_CURRENCY, legacyLabel?: string | null) {
  const suffix = unit === "kg" ? "kg" : unit === "l" ? "L" : unit === "unit" ? t("unité") : null;
  if (suffix) return `${money(n, currency)}/${suffix}`;
  return `${formatNumber(n, 2)} ${legacyLabel ?? ""}`.trim(); // réponse d'un serveur plus ancien
}

export const signedMoney = (n: number, currency = DEFAULT_CURRENCY) =>
  (n > 0 ? "+" : n < 0 ? "−" : "") + money(Math.abs(n), currency);

export function distance(km?: number | null) {
  if (km === null || km === undefined) return "";
  if (km < 1) return `${formatNumber(Math.max(10, Math.round((km * 1000) / 10) * 10))} m`;
  return `${formatNumber(km, km < 10 ? 1 : 0)} km`; // i18n-ignore
}

export function relativeDate(iso: string) {
  const days = (Date.now() - new Date(iso).getTime()) / 86400000;
  if (days < 1 / 24) return t("à l'instant");
  if (days < 1) return t("il y a {n} h", { n: Math.round(days * 24) });
  if (days < 2) return t("hier");
  if (days < 7) return tn(Math.floor(days), "il y a {n} jour", "il y a {n} jours");
  if (days < 30) return t("il y a {n} sem.", { n: Math.floor(days / 7) });
  return t("il y a {n} mois", { n: Math.floor(days / 30) });
}

/** « il y a 25 min », « il y a 3 h » : pour ce qui change dans la journée (bons plans anti-gaspi). */
export function sinceLabel(iso: string) {
  const minutes = (Date.now() - new Date(iso).getTime()) / 60000;
  if (minutes < 1) return t("à l'instant");
  if (minutes < 60) return t("il y a {n} min", { n: Math.floor(minutes) });
  if (minutes < 24 * 60) return t("il y a {n} h", { n: Math.floor(minutes / 60) });
  return relativeDate(iso);
}

/** Date courte : « 12 nov. » / « 12 Nov », avec l'année si elle n'est pas celle en cours. */
export function shortDate(iso: string) {
  const date = new Date(iso);
  const options: Intl.DateTimeFormatOptions = { day: "numeric", month: "short" };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = "numeric";
  try {
    return date.toLocaleDateString(locale(), options);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/**
 * Normalise une saisie de prix (« 4,19 », « 4.1 », « 4 », « 1 200 » en yens) -> « 4.19 » ou null.
 * Pas plus de deux décimales (le serveur n'en garde pas plus), aucune pour le yen ou le won.
 */
export function parsePrice(input: string, currency = DEFAULT_CURRENCY): string | null {
  const digits = Math.min(currencyDigits(currency), 2);
  let clean = input.replace(/[\s  ']/g, "");
  if (digits === 0) clean = clean.replace(/[.,]/g, "");
  else clean = clean.replace(",", ".");
  const pattern = digits === 0 ? /^\d{1,7}$/ : new RegExp(`^\\d{1,7}(\\.\\d{0,${digits}})?$`);
  if (!pattern.test(clean)) return null;
  const n = Number(clean);
  if (!isFinite(n) || n < (digits === 0 ? 1 : 0.05) || n >= 10_000_000) return null;
  return n.toFixed(digits);
}

/** Clé de contrôle EAN/UPC : évite d'envoyer une lecture ratée au serveur. */
export function isValidBarcode(code: string) {
  const digits = code.replace(/\D/g, "");
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  const body = digits.slice(0, -1).split("").reverse();
  const sum = body.reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 3 : 1), 0);
  if ((10 - (sum % 10)) % 10 === Number(digits[digits.length - 1])) return true;
  // UPC-E (8 chiffres, commence par 0 ou 1) : validé côté serveur après expansion
  return digits.length === 8 && (digits[0] === "0" || digits[0] === "1");
}

/** Types de promotion ; le libellé est traduit à l'affichage (promotionName). */
export const PROMO_TYPES: { value: string; label: string }[] = [
  { value: "sale", label: msg("Promotion") },
  { value: "loyalty", label: msg("Prix fidélité") },
  { value: "multi_buy", label: msg("2+1, 3 pour 2…") },
  { value: "bundle", label: msg("Lot") },
  { value: "clearance", label: msg("Date courte") },
  { value: "coupon", label: msg("Bon de réduction") },
];

/**
 * Nom d'une promotion dans la langue de l'app. Le texte saisi en magasin (« 2+1 offert ») est
 * gardé tel quel ; les libellés automatiques du serveur (en français) sont traduits.
 */
export function promotionName(type?: string | null, label?: string | null): string {
  const known = PROMO_TYPES.find((p) => p.value === type);
  const auto = !label || label === known?.label || AUTO_PROMOTION_LABELS.includes(label);
  if (!auto) return label;
  if (known) return t(known.label);
  return type === "other" ? t("Offre") : t("Promo");
}

/** Libellés écrits par le serveur (Open Prices, tickets de caisse), traduits à l'affichage */
const AUTO_PROMOTION_LABELS = ["Promo", "Promotion", "Prix fidélité", "Carte fidélité", "Offre quantité", "Lot", // i18n-ignore
  "Date courte", "Bon de réduction", "Offre", "Remise"]; // i18n-ignore

/** Distance à vol d'oiseau entre deux points, en kilomètres. */
export function haversineKm(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}
