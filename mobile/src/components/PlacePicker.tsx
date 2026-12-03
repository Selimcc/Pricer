import Ionicons from "@expo/vector-icons/Ionicons";
import React, { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { searchPlaces, type Place } from "../geo";
import { t } from "../i18n";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import { IconButton } from "../ui";
import { AppModal } from "./AppModal";

/**
 * Où chercher les prix : la position du téléphone, ou une ville du monde entier (nom, ou code
 * postal en France). Utile quand la localisation est refusée, ou pour préparer ses courses ailleurs.
 */
export function PlacePicker({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { choosePlace, switchToGps, locationMode, placeLabel, showToast, coords } = useApp();
  const insets = useSafeAreaInsets();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef("");

  useEffect(() => {
    if (visible) {
      setQuery("");
      setResults([]);
      setProblem(null);
    }
  }, [visible]);

  function search(text: string) {
    setQuery(text);
    setProblem(null);
    if (timer.current) clearTimeout(timer.current);
    const q = text.trim();
    latest.current = q;
    if (q.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    timer.current = setTimeout(async () => {
      try {
        const found = await searchPlaces(q, locationMode === "denied" ? null : coords);
        if (latest.current === q) setResults(found);
      } catch {
        if (latest.current === q) setProblem(t("Recherche impossible pour l'instant. Vérifie ta connexion."));
      } finally {
        if (latest.current === q) setSearching(false);
      }
    }, 250);
  }

  async function locate() {
    setLocating(true);
    setProblem(null);
    const ok = await switchToGps();
    setLocating(false);
    if (ok) {
      onClose();
      return;
    }
    setProblem(t("Localisation refusée. Autorise-la dans les réglages de ton téléphone (ou du navigateur), ou choisis une ville ci-dessous."));
  }

  function pick(place: Place) {
    choosePlace(place);
    showToast(t("Prix autour de {place}.", { place: place.label }), "success");
    onClose();
  }

  return (
    <AppModal visible={visible} onClose={onClose}>
      <View style={[styles.head, { paddingTop: (Platform.OS === "android" ? insets.top : 0) + space.lg }]}>
        <View style={{ flex: 1 }}>
          <Text style={type.heading}>{t("Où fais-tu tes courses ?")}</Text>
          {placeLabel ? <Text style={type.small}>{t("Actuellement : {place}", { place: placeLabel })}</Text> : null}
        </View>
        <IconButton icon="close" label={t("Fermer")} onPress={onClose} />
      </View>

      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <Pressable onPress={locate} style={({ pressed }) => [styles.gps, pressed && { opacity: 0.85 }]} accessibilityRole="button">
          <View style={styles.gpsIcon}>
            {locating ? <ActivityIndicator color={colors.ink} /> : <Ionicons name="navigate" size={20} color={colors.ink} />}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={type.bodyStrong}>{t("Utiliser ma position")}</Text>
            <Text style={type.tiny}>{locationMode === "gps" ? t("Déjà active") : t("Les magasins les plus proches de toi")}</Text>
          </View>
          {locationMode === "gps" && <Ionicons name="checkmark-circle" size={22} color={colors.good} />}
        </Pressable>

        <Text style={styles.label}>{t("Ou choisis une ville")}</Text>
        <View style={styles.search}>
          <Ionicons name="search" size={18} color={colors.muted} />
          <TextInput
            value={query}
            onChangeText={search}
            placeholder={t("Ville ou code postal")}
            placeholderTextColor={colors.muted}
            autoCorrect={false}
            returnKeyType="search"
            style={styles.searchInput}
            accessibilityLabel={t("Ville ou code postal")}
          />
          {searching && <ActivityIndicator color={colors.muted} />}
        </View>

        {problem && <Text style={[type.small, { color: colors.bad, marginTop: space.sm }]}>{problem}</Text>}

        {results.length > 0 ? (
          <View style={styles.results}>
            {results.map((p) => (
              <Pressable
                key={`${p.label}-${p.postcode}-${p.latitude}`}
                onPress={() => pick(p)}
                style={({ pressed }) => [styles.result, pressed && { backgroundColor: colors.navySoft }]}
                accessibilityRole="button"
                accessibilityLabel={[p.label, p.postcode, p.context].filter(Boolean).join(", ")}
              >
                <Ionicons name="location-outline" size={20} color={colors.inkSoft} />
                <View style={{ flex: 1 }}>
                  <Text style={type.bodyStrong}>{p.label}</Text>
                  <Text style={type.tiny} numberOfLines={1}>
                    {[p.postcode, p.context].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              </Pressable>
            ))}
          </View>
        ) : query.trim().length >= 2 && !searching && !problem ? (
          <Text style={[type.small, { marginTop: space.md }]}>{t("Aucune ville trouvée. Vérifie l'orthographe, ou essaie le nom d'une ville voisine.")}</Text>
        ) : null}

        <Text style={[type.tiny, { marginTop: space.xl }]}>
          {t("Ta position n'est jamais enregistrée sur le serveur. La ville choisie reste sur ton téléphone.")}
        </Text>
        <Text style={[type.tiny, { marginTop: space.sm }]}>
          {t("Villes : © contributeurs OpenStreetMap (Photon) et IGN.")}
        </Text>
      </ScrollView>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingHorizontal: space.lg,
    paddingBottom: space.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.surface,
  },
  body: { padding: space.lg, paddingBottom: space.xxl },
  gps: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.md,
  },
  gpsIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { ...type.bodyStrong, marginTop: space.xl, marginBottom: space.sm },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.md,
  },
  searchInput: { flex: 1, paddingVertical: 14, fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
  results: { marginTop: space.md, backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  result: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
