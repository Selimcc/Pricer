import Ionicons from "@expo/vector-icons/Ionicons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { t } from "../i18n";
import { iosBrowser } from "../platform";
import { colors, fonts, radius, space, type } from "../theme";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

/** « Touche **Partager** » : les mots entre ** (noms des boutons d'iOS) sont en gras. */
function bold(text: string): React.ReactNode {
  return text.split("**").map((part, i) =>
    i % 2 ? (
      <Text key={i} style={{ fontFamily: fonts.semibold }}>
        {part}
      </Text>
    ) : (
      part
    ),
  );
}

/** Les gestes pour installer la version web sur un iPhone, selon le navigateur et sa version. */
function steps(): { icon: IconName; text: React.ReactNode }[] {
  const { safari, version } = iosBrowser();
  const first: { icon: IconName; text: string } = !safari
    ? { icon: "share-outline", text: t("Ouvre le menu **Partager** du navigateur") }
    : version !== null && version >= 26
      ? { icon: "ellipsis-horizontal-circle-outline", text: t("Touche **⋯** à côté de l'adresse, puis **Partager**") }
      : { icon: "share-outline", text: t("Touche **Partager**, en bas de Safari") };
  return [
    { icon: first.icon, text: bold(first.text) },
    { icon: "add-circle-outline", text: bold(t("Choisis **Sur l'écran d'accueil**, puis **Ajouter**")) },
    { icon: "pricetag-outline", text: t("Ouvre Pricer depuis sa nouvelle icône") },
  ];
}

export function InstallSteps({ tone = "dark" }: { tone?: "dark" | "light" }) {
  const dark = tone === "dark";
  return (
    <View style={{ gap: space.sm }}>
      {steps().map((step, i) => (
        <View key={i} style={styles.step}>
          <View style={[styles.badge, dark ? styles.badgeDark : styles.badgeLight]}>
            <Text style={[styles.number, { color: dark ? colors.promoInk : colors.white }]}>{i + 1}</Text>
          </View>
          <Ionicons name={step.icon} size={20} color={dark ? colors.promo : colors.ink} />
          <Text style={[type.small, { flex: 1, color: dark ? "#E3E8F2" : colors.inkSoft }]}>{step.text}</Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  step: { flexDirection: "row", alignItems: "center", gap: space.sm },
  badge: { width: 22, height: 22, borderRadius: radius.pill, alignItems: "center", justifyContent: "center" },
  badgeDark: { backgroundColor: colors.promo },
  badgeLight: { backgroundColor: colors.navy },
  number: { fontFamily: fonts.bold, fontSize: 12 },
});
