import Ionicons from "@expo/vector-icons/Ionicons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { iosBrowser } from "../platform";
import { colors, fonts, radius, space, type } from "../theme";

type IconName = React.ComponentProps<typeof Ionicons>["name"];

const B = ({ children }: { children: React.ReactNode }) => <Text style={{ fontFamily: fonts.semibold }}>{children}</Text>;

/** Les gestes pour installer la version web sur un iPhone, selon le navigateur et sa version. */
function steps(): { icon: IconName; text: React.ReactNode }[] {
  const { safari, version } = iosBrowser();
  const first: { icon: IconName; text: React.ReactNode } = !safari
    ? { icon: "share-outline", text: <>Ouvre le menu <B>Partager</B> du navigateur</> }
    : version !== null && version >= 26
      ? { icon: "ellipsis-horizontal-circle-outline", text: <>Touche <B>⋯</B> à côté de l'adresse, puis <B>Partager</B></> }
      : { icon: "share-outline", text: <>Touche <B>Partager</B>, en bas de Safari</> };
  return [
    first,
    { icon: "add-circle-outline", text: <>Choisis <B>Sur l'écran d'accueil</B>, puis <B>Ajouter</B></> },
    { icon: "pricetag-outline", text: <>Ouvre Pricer depuis sa nouvelle icône</> },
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
