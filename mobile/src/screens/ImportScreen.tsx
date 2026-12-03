/**
 * Page d'import des prix relevés pendant les courses : https://<app>/import (app web).
 *
 * Sert à la tâche « panier de la semaine » : elle lit les produits à suivre (#watchlist), pose le
 * JSON des prix relevés sur les sites dans #payload, clique sur #import et lit #result. Les appels
 * partent avec la clé d'accès déjà enregistrée dans l'app : la tâche ne la voit jamais.
 */
import React, { useEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { api } from "../api";
import { t } from "../i18n";
import { useApp } from "../state";
import { colors, radius, space, type } from "../theme";
import { Button, Header, SectionTitle } from "../ui";

// Marqueurs lus par la tâche : les mêmes dans toutes les langues
const OK = "IMPORT OK"; // i18n-ignore
const FAILED = "ERREUR"; // i18n-ignore

export function ImportScreen() {
  const insets = useSafeAreaInsets();
  const { userId } = useApp();
  const input = useRef<TextInput>(null);
  const typed = useRef("");
  const [watchlist, setWatchlist] = useState(t("Chargement…"));
  const [result, setResult] = useState(t("En attente."));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!userId) return;
    api
      .watchlist(userId)
      .then((rows) => setWatchlist(JSON.stringify(rows, null, 2)))
      .catch((e) => setWatchlist(`${FAILED}\n${e instanceof Error ? e.message : String(e)}`));
  }, [userId]);

  // Le JSON peut être posé par un script (document.getElementById("payload").value = …) :
  // on relit le champ au moment du clic, pas seulement ce qui a été tapé.
  function payloadText() {
    const node = input.current as unknown as { value?: unknown } | null;
    return Platform.OS === "web" && typeof node?.value === "string" ? node.value : typed.current;
  }

  async function run() {
    let body: unknown;
    try {
      body = JSON.parse(payloadText());
    } catch (e) {
      setResult(`${FAILED}\n${t("JSON invalide : {error}", { error: String(e) })}`);
      return;
    }
    setBusy(true);
    setResult(t("Import en cours…"));
    try {
      const stats = await api.importBasket(body);
      setResult(`${OK}\n${JSON.stringify(stats, null, 2)}`);
    } catch (e) {
      setResult(`${FAILED}\n${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Header
        title={t("Prix des courses")}
        subtitle={t("Relevés sur les sites des enseignes")}
        onBack={Platform.OS === "web" ? () => window.location.assign("/") : undefined}
      />
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: insets.bottom + space.xl, gap: space.md }}>
        <Text style={type.small}>
          {t("Les prix relevés pendant les courses de la semaine arrivent ici. Dans l'app, ils apparaissent avec le nom du site (« Prix carrefour.fr »), dans le magasin de l'enseigne le plus proche de la zone indiquée.")}
        </Text>

        <SectionTitle>{t("Produits à suivre")}</SectionTitle>
        <Text style={type.small}>{t("Produits de ta liste de courses à relever aussi sur les sites, les moins récemment relevés d'abord.")}</Text>
        <Text nativeID="watchlist" selectable style={styles.code}>
          {watchlist}
        </Text>

        <SectionTitle>{t("Prix à importer")}</SectionTitle>
        <TextInput
          ref={input}
          nativeID="payload"
          multiline
          defaultValue=""
          onChangeText={(text) => (typed.current = text)}
          accessibilityLabel={t("JSON des prix relevés")}
          placeholder={t("Colle ici le JSON des prix relevés")}
          placeholderTextColor={colors.muted}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          style={[styles.code, styles.input]}
        />
        <Button nativeID="import" label={t("Importer")} icon="cloud-upload-outline" onPress={run} loading={busy} />
        <Text nativeID="result" selectable accessibilityLiveRegion="polite" style={styles.code}>
          {result}
        </Text>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  code: {
    fontFamily: Platform.OS === "web" ? "ui-monospace, Menlo, Consolas, monospace" : undefined, // i18n-ignore
    fontSize: 12,
    lineHeight: 17,
    color: colors.ink,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    padding: space.md,
  },
  input: { minHeight: 220, textAlignVertical: "top" },
});
