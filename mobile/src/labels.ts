/**
 * Libellés construits dans l'app à partir des codes renvoyés par le serveur (source d'un prix,
 * fiabilité d'un contributeur, fraîcheur d'un relevé, niveau). Le serveur envoie aussi ces
 * libellés en français, pour les anciennes versions de l'app ; ici ils suivent la langue choisie.
 */
import { msg, t, tn } from "./i18n";
import type { ContributorBadge } from "./types";

const SOURCES: Record<string, string> = {
  community: msg("Communauté"),
  receipt: msg("Ticket de caisse"),
  online: msg("Prix en ligne"),
  demo: msg("Démo"),
};

/** « Communauté », « Ticket de caisse », « Open Prices », « Prix carrefour.fr »… */
export function sourceName(source?: string | null, serverLabel?: string | null): string {
  // Prix lu sur le site d'une enseigne : le serveur dit lequel, dans la langue de l'app
  if (source === "online" && serverLabel) return serverLabel;
  if (source && SOURCES[source]) return t(SOURCES[source]);
  if (source === "open_prices") return "Open Prices"; // i18n-ignore
  return serverLabel || source || "";
}

/** Fiabilité de la personne qui a posté : « Contributeur fiable », « 2 relevés confirmés »… */
export function contributorLabel(badge: ContributorBadge): string {
  switch (badge.level) {
    case "trusted":
      return t("Contributeur fiable");
    case "doubtful":
      return t("Plusieurs relevés contestés");
    case "new":
      return t("Nouveau contributeur");
    default:
      return badge.confirmed
        ? tn(badge.confirmed, "{n} relevé confirmé", "{n} relevés confirmés")
        : t("Pas encore de relevé confirmé");
  }
}

/** « Aujourd'hui », « Il y a 3 jours », « La semaine dernière »… (âge d'un relevé de prix) */
export function freshnessLabel(iso: string): string {
  const days = (Date.now() - new Date(iso).getTime()) / 86400000;
  if (days < 0.25) return t("Il y a quelques heures");
  if (days < 1) return t("Aujourd'hui");
  if (days < 2) return t("Hier");
  if (days < 7) return t("Il y a {n} jours", { n: Math.floor(days) });
  if (days < 14) return t("La semaine dernière");
  if (days < 60) return t("Il y a {n} semaines", { n: Math.floor(days / 7) });
  return t("Il y a {n} mois", { n: Math.floor(days / 30) });
}

const LEVELS: Record<string, string> = {
  newcomer: msg("Nouveau venu"),
  scout: msg("Éclaireur"),
  pillar: msg("Pilier du quartier"),
  legend: msg("Légende du rayon"),
};

/** Niveau de contributeur (« Éclaireur »…) d'après sa clé ; sinon le nom envoyé par le serveur. */
export function levelName(key?: string | null, serverName?: string | null): string {
  return key && LEVELS[key] ? t(LEVELS[key]) : serverName ?? "";
}

/** Réduction d'un bon plan : « −30 % » (français), « −30% » (anglais) */
export const percentOff = (n: number) => t("−{n} %", { n });

const FAMILIES: Record<string, string> = {
  off: msg("Alimentation"),
  demo: msg("Alimentation"),
  obf: msg("Hygiène et beauté"),
  opff: msg("Animaux"),
  opf: msg("Maison et entretien"),
  user: msg("Ajouté par la communauté"),
};

/** Rayon du produit (« Alimentation », « Hygiène et beauté »…) d'après sa source. */
export function familyName(source?: string | null, serverName?: string | null): string | null {
  return source && FAMILIES[source] ? t(FAMILIES[source]) : serverName ?? null;
}
