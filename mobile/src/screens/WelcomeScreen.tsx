import Ionicons from "@expo/vector-icons/Ionicons";
import React, { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApiError, api } from "../api";
import { InstallSteps } from "../components/InstallSteps";
import { API_URL, APP_NAME } from "../config";
import { t } from "../i18n";
import { canSuggestInstall } from "../platform";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import { Button } from "../ui";

/**
 * Premier lancement : Pricer est en test privé, il faut la clé d'accès de l'API.
 * Sur un iPhone, dans Safari, on explique d'abord comment installer l'app : la version
 * installée a sa propre mémoire, la clé saisie dans Safari ne la suivrait pas.
 */
export function WelcomeScreen() {
  const { serverUrl, setServerUrl, setApiKeyOverride, checkServer, showToast } = useApp();
  const insets = useSafeAreaInsets();
  const [key, setKey] = useState("");
  const [url, setUrl] = useState(serverUrl);
  const [showServer, setShowServer] = useState(serverUrl !== API_URL);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const suggestInstall = canSuggestInstall();

  async function submit() {
    const typed = key.trim();
    if (!typed) {
      setError(t("Entre la clé d'accès qu'on t'a donnée."));
      return;
    }
    const address = url.trim().replace(/\/$/, "");
    if (showServer && !/^https?:\/\/.+/.test(address)) {
      setError(t("L'adresse du serveur doit commencer par https:// (ou http:// pour un serveur maison)."));
      return;
    }
    setChecking(true);
    setError(null);
    if (showServer) setServerUrl(address === API_URL ? null : address);
    setApiKeyOverride(typed);
    try {
      await api.ping();
      await checkServer();
      showToast(t("C'est parti ! Scanne ton premier produit."), "success");
    } catch (e) {
      setApiKeyOverride(null);
      setError(
        e instanceof ApiError && e.code === "api_key_required"
          ? t("Cette clé n'est pas la bonne. Vérifie-la, majuscules comprises.")
          : t("Pas de réponse du serveur. Vérifie ta connexion, puis réessaie."),
      );
    } finally {
      setChecking(false);
    }
  }

  return (
    <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView
        contentContainerStyle={[styles.body, { paddingTop: insets.top + space.xxl, paddingBottom: insets.bottom + space.xl }]}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.brand}>{APP_NAME}</Text>
        <Text style={styles.lead}>{t("Le vrai prix de tes courses, dans les magasins autour de toi.")}</Text>

        {suggestInstall && (
          <View style={styles.install}>
            <Text style={styles.installTitle}>{t("D'abord, installe l'app")}</Text>
            <InstallSteps />
            <Text style={styles.installNote}>
              {t("L'app installée a sa propre mémoire : entre ta clé une fois dedans, pas ici dans le navigateur.")}
            </Text>
          </View>
        )}

        <View style={styles.card}>
          <View style={styles.cardHead}>
            <View style={styles.keyIcon}>
              <Ionicons name="key-outline" size={20} color={colors.ink} />
            </View>
            <Text style={type.heading}>{t("Ta clé d'accès")}</Text>
          </View>
          <Text style={type.small}>{t("Pricer est en test privé. Entre la clé qu'on t'a donnée pour voir les prix.")}</Text>
          <TextInput
            value={key}
            onChangeText={(value) => {
              setKey(value);
              setError(null);
            }}
            onSubmitEditing={submit}
            placeholder={t("Clé d'accès")}
            placeholderTextColor={colors.muted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            returnKeyType="go"
            style={styles.input}
            accessibilityLabel={t("Clé d'accès")}
          />
          {showServer && (
            <TextInput
              value={url}
              onChangeText={setUrl}
              placeholder="https://ton-api.vercel.app"
              placeholderTextColor={colors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={styles.input}
              accessibilityLabel={t("Adresse du serveur")}
            />
          )}
          {error && (
            <View style={styles.error} accessibilityLiveRegion="polite">
              <Ionicons name="alert-circle" size={18} color={colors.bad} />
              <Text style={[type.small, { flex: 1, color: colors.bad }]}>{error}</Text>
            </View>
          )}
          <Button label={t("Continuer")} icon="arrow-forward" onPress={submit} loading={checking} />
        </View>

        {!showServer && (
          <Pressable onPress={() => setShowServer(true)} style={styles.link} accessibilityRole="button">
            <Text style={styles.linkText}>{t("Utiliser un autre serveur")}</Text>
          </Pressable>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: space.lg, gap: space.lg },
  brand: { fontFamily: fonts.displayHeavy, fontSize: 52, lineHeight: 54, color: colors.ink, letterSpacing: -1 },
  lead: { ...type.body, color: colors.inkSoft, marginTop: -space.sm },
  install: { backgroundColor: colors.navy, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  installTitle: { fontFamily: fonts.display, fontSize: 24, color: colors.white },
  installNote: { fontFamily: fonts.medium, fontSize: 13, lineHeight: 18, color: "#B9C3DA" },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md },
  cardHead: { flexDirection: "row", alignItems: "center", gap: space.sm },
  keyIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
  },
  input: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.md,
    paddingVertical: 14,
    fontFamily: fonts.medium,
    fontSize: 16,
    color: colors.ink,
  },
  error: { flexDirection: "row", gap: space.sm, backgroundColor: colors.badSoft, borderRadius: radius.md, padding: space.md },
  link: { alignSelf: "center", padding: space.sm },
  linkText: { fontFamily: fonts.semibold, fontSize: 15, color: colors.inkSoft, textDecorationLine: "underline" },
});
