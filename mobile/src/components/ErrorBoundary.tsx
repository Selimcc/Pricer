import Ionicons from "@expo/vector-icons/Ionicons";
import React from "react";
import { StyleSheet, Text, View } from "react-native";

import { reportError } from "../errors";
import { isWeb } from "../platform";
import { colors, radius, space, type } from "../theme";
import { Button } from "../ui";
import { t } from "../i18n";

type Props = {
  children: React.ReactNode;
  /** Écran plutôt que l'app entière : on propose de revenir en arrière */
  onBack?: () => void;
};

/**
 * Filet de sécurité : si un écran plante, on affiche un message (et on envoie le rapport)
 * au lieu d'une page blanche. Un écran qui plante n'emporte pas le reste de l'app.
 */
export class ErrorBoundary extends React.Component<Props, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    reportError(error, { componentStack: info.componentStack ?? undefined });
  }

  render() {
    if (!this.state.failed) return this.props.children;
    const { onBack } = this.props;
    return (
      <View style={styles.screen} accessibilityRole="alert">
        <View style={styles.card}>
          <View style={styles.icon}>
            <Ionicons name="bandage-outline" size={28} color={colors.ink} />
          </View>
          <Text style={[type.heading, { textAlign: "center" }]}>{t("Cet écran a planté")}</Text>
          <Text style={[type.small, { textAlign: "center" }]}>
            {t("Le rapport d'erreur est parti automatiquement. Tu peux réessayer, ou revenir en arrière.")}
          </Text>
          <View style={styles.actions}>
            <Button label={t("Réessayer")} icon="refresh" onPress={() => this.setState({ failed: false })} />
            {onBack ? (
              <Button label={t("Revenir en arrière")} variant="secondary" onPress={onBack} />
            ) : isWeb ? (
              <Button label={t("Recharger l'app")} variant="secondary" onPress={() => window.location.reload()} />
            ) : null}
          </View>
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg, justifyContent: "center", padding: space.lg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.xl, gap: space.sm, alignItems: "center" },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.navySoft,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.xs,
  },
  actions: { alignSelf: "stretch", gap: space.sm, marginTop: space.md },
});
