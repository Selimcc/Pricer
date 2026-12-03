import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { useEffect, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { canSuggestInstall } from "../platform";
import { canPromptInstall, onInstallPromptChange, promptInstall } from "../pwa";
import { colors, radius, space, type } from "../theme";
import { Button, IconButton } from "../ui";
import { InstallSteps } from "./InstallSteps";
import { t } from "../i18n";

const DISMISSED = "pricer.installHintDismissed";

/**
 * Version web ouverte dans le navigateur : on propose d'installer l'app sur l'écran d'accueil
 * (plein écran, icône, démarrage instantané). iPhone : les gestes à faire dans Safari ;
 * Android : le bouton « Installer » du navigateur. Masquable pour de bon.
 */
export function InstallHint() {
  const [dismissed, setDismissed] = useState(true);
  const [promptable, setPromptable] = useState(canPromptInstall());
  const ios = canSuggestInstall();

  useEffect(() => {
    AsyncStorage.getItem(DISMISSED)
      .then((v) => setDismissed(v === "1"))
      .catch(() => setDismissed(false));
    return onInstallPromptChange(setPromptable);
  }, []);

  if (dismissed || (!ios && !promptable)) return null;

  function dismiss() {
    setDismissed(true);
    AsyncStorage.setItem(DISMISSED, "1").catch(() => {});
  }

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={[type.bodyStrong, { flex: 1 }]}>{t("Installe Pricer sur ton écran d'accueil")}</Text>
        <IconButton icon="close" label={t("Masquer")} size={32} onPress={dismiss} />
      </View>
      <Text style={type.small}>{t("Plein écran, une icône comme une vraie app, et un démarrage instantané même sans réseau.")}</Text>
      {ios ? (
        <InstallSteps tone="light" />
      ) : (
        <Button
          label={t("Installer l'app")}
          icon="download-outline"
          compact
          onPress={async () => {
            if (await promptInstall()) dismiss();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginTop: space.xl,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
    gap: space.md,
    borderWidth: 2,
    borderColor: colors.promo,
  },
  head: { flexDirection: "row", alignItems: "center", gap: space.sm },
});
