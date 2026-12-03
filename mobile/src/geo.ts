/**
 * Villes du monde entier, pour choisir où chercher les prix (position refusée, courses ailleurs)
 * et afficher le nom de la ville dans la version web.
 *
 * - Photon (photon.komoot.io), données OpenStreetMap : toutes les villes du monde, dans la
 *   langue de l'app (« Genève » / « Geneva »), les plus proches d'abord.
 * - Géoplateforme de l'IGN, pour la France : la référence pour les codes postaux français.
 *
 * Les deux sont publics, gratuits et appelables depuis le navigateur.
 */
import * as Location from "expo-location";

import { language } from "./i18n";
import { isWeb } from "./platform";
import type { Coords } from "./types";

const IGN = "https://data.geopf.fr/geocodage";
const PHOTON = "https://photon.komoot.io";
const TIMEOUT_MS = 8000;
const MAX_RESULTS = 8;

export type Place = {
  /** « Maisons-Laffitte », « Genève » */
  label: string;
  postcode?: string;
  /** « Yvelines, France », « Genève, Suisse » */
  context?: string;
  /** Code pays ISO (« FR », « CH ») */
  country?: string;
  latitude: number;
  longitude: number;
};

type Feature = {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | number | undefined>;
};

async function getJson(url: string): Promise<{ features?: Feature[] }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`géocodage : HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const photonLang = () => (language() === "fr" ? "fr" : "en");

function point(f: Feature): { latitude: number; longitude: number } | null {
  const [longitude, latitude] = f.geometry?.coordinates ?? [];
  return typeof latitude === "number" && typeof longitude === "number" ? { latitude, longitude } : null;
}

/** Villes de France (IGN) : noms et codes postaux. score : pertinence de 0 à 1. */
async function searchFrance(q: string): Promise<(Place & { score: number })[]> {
  const data = await getJson(`${IGN}/search?q=${encodeURIComponent(q)}&type=municipality&limit=6&autocomplete=1`);
  return (data.features ?? []).flatMap((f) => {
    const at = point(f);
    const p = f.properties ?? {};
    const label = text(p.name) ?? text(p.city) ?? text(p.label);
    if (!at || !label) return [];
    // « 78, Yvelines, Île-de-France » -> « Yvelines, France »
    const department = text(p.context)?.split(",")[1]?.trim();
    return [{
      label,
      postcode: text(p.postcode),
      context: [department, "France"].filter(Boolean).join(", "), // i18n-ignore
      country: "FR",
      ...at,
      score: typeof p.score === "number" ? p.score : 0,
    }];
  });
}

/** Lieux qui ne sont pas des villes (comté, région, pays) */
const NOT_A_TOWN = new Set(["county", "state", "region", "province", "country", "continent"]);

/** Villes du monde (Photon), les plus proches de la position actuelle d'abord. */
async function searchWorld(q: string, near?: Coords | null): Promise<Place[]> {
  const bias = near ? `&lat=${near.latitude.toFixed(2)}&lon=${near.longitude.toFixed(2)}` : "";
  const data = await getJson(
    `${PHOTON}/api?q=${encodeURIComponent(q)}&limit=10&lang=${photonLang()}&layer=city&layer=district${bias}`,
  );
  return (data.features ?? []).flatMap((f) => {
    const at = point(f);
    const p = f.properties ?? {};
    const label = text(p.name);
    if (!at || !label || NOT_A_TOWN.has(String(p.osm_value))) return [];
    return [{
      label,
      postcode: text(p.postcode)?.split(";")[0],
      context: [text(p.state) ?? text(p.county), text(p.country)].filter(Boolean).join(", "),
      country: text(p.countrycode)?.toUpperCase(),
      ...at,
    }];
  });
}

const samePlace = (a: Place, b: Place) =>
  a.label.localeCompare(b.label, undefined, { sensitivity: "base" }) === 0 &&
  Math.abs(a.latitude - b.latitude) < 0.1 && Math.abs(a.longitude - b.longitude) < 0.1;

/**
 * Villes correspondant à un nom ou un code postal (« maisons laf », « 78600 », « genève »).
 * Un code postal : la France d'abord (l'IGN les connaît tous) ; un nom : le monde entier,
 * complété par les communes françaises qui correspondent vraiment.
 */
export async function searchPlaces(query: string, near?: Coords | null): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const [france, world] = await Promise.allSettled([searchFrance(q), searchWorld(q, near)]);
  if (france.status === "rejected" && world.status === "rejected") throw world.reason;
  const fr = france.status === "fulfilled" ? france.value : [];
  const all = world.status === "fulfilled" ? world.value : [];
  const looksLikePostcode = /\d/.test(q);
  const ordered = looksLikePostcode
    ? [...fr, ...all]
    : [...all, ...fr.filter((p) => p.score >= 0.75 || world.status === "rejected")];
  const places: Place[] = [];
  for (const candidate of ordered) {
    const { score: _score, ...place } = candidate as Place & { score?: number };
    const twin = places.find((p) => samePlace(p, place));
    if (twin) {
      twin.postcode ??= place.postcode;
      continue;
    }
    places.push(place);
  }
  return places.slice(0, MAX_RESULTS);
}

/**
 * Nom de la ville autour d'une position. Sur téléphone, le géocodeur du système ; dans le
 * navigateur (qui n'en a pas), Photon, puis l'IGN pour la France, avec une position arrondie
 * à ~1 km : la ville n'a pas besoin de plus de précision.
 */
export async function cityName(coords: Coords): Promise<string | null> {
  if (!isWeb) {
    try {
      const [first] = await Location.reverseGeocodeAsync(coords);
      const city = first?.city || first?.subregion;
      if (city) return city;
    } catch {
      // on tente Photon
    }
  }
  const lat = coords.latitude.toFixed(2);
  const lon = coords.longitude.toFixed(2);
  try {
    const data = await getJson(`${PHOTON}/reverse?lat=${lat}&lon=${lon}&limit=1&lang=${photonLang()}&layer=city`);
    const name = text(data.features?.[0]?.properties?.name) ?? text(data.features?.[0]?.properties?.city);
    if (name) return name;
  } catch {
    // on tente l'IGN, pour la France seulement
  }
  const inFrance = coords.latitude > 41.3 && coords.latitude < 51.1 && coords.longitude > -5.2 && coords.longitude < 9.6;
  if (!inFrance) return null;
  try {
    const data = await getJson(`${IGN}/reverse?lat=${coords.latitude.toFixed(3)}&lon=${coords.longitude.toFixed(3)}&limit=1`);
    return text(data.features?.[0]?.properties?.city) ?? null;
  } catch {
    return null;
  }
}
