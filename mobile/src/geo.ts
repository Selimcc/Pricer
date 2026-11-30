/**
 * Villes et codes postaux : API de géocodage de la Géoplateforme (IGN), publique et gratuite,
 * appelable depuis le navigateur. Sert quand la position GPS est refusée ou indisponible, et
 * pour afficher le nom de la ville dans la version web.
 */
import * as Location from "expo-location";

import { isWeb } from "./platform";
import type { Coords } from "./types";

const GEOCODER = "https://data.geopf.fr/geocodage";
const TIMEOUT_MS = 8000;

export type Place = {
  /** « Maisons-Laffitte » */
  label: string;
  postcode?: string;
  /** « 78, Yvelines, Île-de-France » */
  context?: string;
  latitude: number;
  longitude: number;
};

type Feature = {
  geometry?: { coordinates?: [number, number] };
  properties?: { label?: string; name?: string; city?: string; postcode?: string; context?: string };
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

/** Communes correspondant à un nom ou un code postal (« maisons laf », « 78600 »). */
export async function searchPlaces(query: string): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const data = await getJson(`${GEOCODER}/search?q=${encodeURIComponent(q)}&type=municipality&limit=6&autocomplete=1`);
  return (data.features ?? []).flatMap((f) => {
    const [longitude, latitude] = f.geometry?.coordinates ?? [];
    const label = f.properties?.name ?? f.properties?.city ?? f.properties?.label;
    if (typeof latitude !== "number" || typeof longitude !== "number" || !label) return [];
    return [{ label, postcode: f.properties?.postcode, context: f.properties?.context, latitude, longitude }];
  });
}

/**
 * Nom de la ville autour d'une position. Sur téléphone, le géocodeur du système ; dans le
 * navigateur (qui n'en a pas), la Géoplateforme, avec une position arrondie à ~100 m :
 * la ville n'a pas besoin de plus de précision.
 */
export async function cityName(coords: Coords): Promise<string | null> {
  if (!isWeb) {
    try {
      const [first] = await Location.reverseGeocodeAsync(coords);
      const city = first?.city || first?.subregion;
      if (city) return city;
    } catch {
      // on tente la Géoplateforme
    }
  }
  try {
    const data = await getJson(
      `${GEOCODER}/reverse?lat=${coords.latitude.toFixed(3)}&lon=${coords.longitude.toFixed(3)}&limit=1`,
    );
    return data.features?.[0]?.properties?.city ?? null;
  } catch {
    return null;
  }
}
