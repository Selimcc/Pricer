import React, { useCallback, useEffect, useState } from "react";
import { Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";

import { ApiError, api } from "../api";
import { ContributorMeta } from "../components/DealCard";
import { PlacePicker } from "../components/PlacePicker";
import { API_KEY, API_URL, FORCE_DEMO_LOCATION } from "../config";
import { relativeDate } from "../format";
import { t, tn } from "../i18n";
import { levelName } from "../labels";
import { APP_VERSION } from "../platform";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { Contributions, ReceiptSummary } from "../types";
import { Button, Chip, EmptyState, ErrorBox, Header, Loading, PriceTag, ProductThumb, Row, SectionTitle } from "../ui";

/** Chaque langue est écrite dans sa propre langue, pour qu'on la reconnaisse. */
const LANGUAGE_NAMES = { fr: "Français", en: "English" }; // i18n-ignore

export function ProfileScreen() {
  const { userId, push, useDemoLocation, setUseDemoLocation, locationMode, placeLabel, server, languageSetting, setLanguageSetting } =
    useApp();
  const [placePicker, setPlacePicker] = useState(false);
  const [data, setData] = useState<Contributions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipts, setReceipts] = useState<ReceiptSummary[]>([]);

  const load = useCallback(async () => {
    if (!userId) return;
    setError(null);
    try {
      setData(await api.contributions(userId));
      api.receipts(userId).then(setReceipts).catch(() => setReceipts([]));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Profil indisponible."));
    }
  }, [userId]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <View style={styles.screen}>
      <Header title={t("Moi")} subtitle={t("Tes contributions à la communauté")} />
      <ScrollView contentContainerStyle={styles.body} refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}>
        {error && <ErrorBox message={error} onRetry={load} />}
        {!data && !error && <Loading />}
        {data && (
          <>
            <View style={styles.level}>
              <Text style={styles.levelName}>{levelName(data.level.key, data.level.name)}</Text>
              {data.level.next_name ? (
                <>
                  <View style={styles.bar}>
                    <View style={[styles.barFill, { width: `${Math.max(4, data.level.progress * 100)}%` }]} />
                  </View>
                  <Text style={styles.levelText}>
                    {tn(Math.max(0, (data.level.next_at ?? 0) - data.score), "Encore {n} point pour devenir {level}.", "Encore {n} points pour devenir {level}.", {
                      level: levelName(data.level.next_key, data.level.next_name),
                    })}{" "}
                    {t("Un prix relevé = 1 point, une photo = 1 point, un produit ajouté au catalogue = 2 points.")}
                  </Text>
                </>
              ) : (
                <Text style={styles.levelText}>{t("Le plus haut niveau. Merci pour tout ce que tu partages.")}</Text>
              )}
            </View>

            <View style={styles.reliability}>
              <ContributorMeta badge={data.reliability} />
              <Text style={type.tiny}>
                {data.reliability.confirmed > 0
                  ? tn(data.reliability.confirmed, "{n} de tes relevés a été confirmé par d'autres.", "{n} de tes relevés ont été confirmés par d'autres.") + " "
                  : ""}
                {t("C'est ce que les autres voient à côté de tes bons plans : plus tes relevés sont confirmés, plus on te fait confiance.")}
              </Text>
            </View>

            <View style={styles.stats}>
              <Stat value={data.price_count} label={tn(data.price_count, "prix relevé", "prix relevés")} />
              <Stat value={data.confirmations_received} label={tn(data.confirmations_received, "confirmation reçue", "confirmations reçues")} />
              <Stat value={data.store_count} label={tn(data.store_count, "magasin", "magasins")} />
            </View>

            {data.products_added + data.photos_added > 0 && (
              <Text style={[type.small, { marginTop: space.md }]}>
                {t("Catalogue : {products}, {photos}.", {
                  products: tn(data.products_added, "{n} produit ajouté", "{n} produits ajoutés"),
                  photos: tn(data.photos_added, "{n} photo de produit", "{n} photos de produit"),
                })}
              </Text>
            )}

            <SectionTitle>{t("Tes derniers relevés")}</SectionTitle>
            {data.recent.length === 0 ? (
              <EmptyState
                icon="pricetag-outline"
                title={t("Aucun relevé pour l'instant")}
                text={t("Scanne un produit en magasin puis appuie sur « Relever un prix ». C'est ce qui fait vivre l'app.")}
              />
            ) : (
              <View style={styles.list}>
                {data.recent.map((r) => (
                  <Pressable key={r.id} style={styles.row} onPress={() => push({ name: "product", ean: r.ean })}>
                    <ProductThumb uri={r.image_url} size={40} />
                    <View style={{ flex: 1 }}>
                      <Text style={type.bodyStrong} numberOfLines={1}>{r.product}</Text>
                      <Text style={type.tiny} numberOfLines={1}>
                        {r.chain} · {relativeDate(r.observed_at)}
                        {r.confirmations ? " · " + t("confirmé {n}×", { n: r.confirmations }) : ""}
                      </Text>
                    </View>
                    <PriceTag value={r.price} currency={r.currency} size="sm" />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        )}

        {receipts.length > 0 && (
          <>
            <SectionTitle>{t("Tes tickets")}</SectionTitle>
            <View style={styles.list}>
              {receipts.slice(0, 10).map((r) => (
                <Pressable key={r.id} style={styles.row} onPress={() => push({ name: "receipt", id: r.id })}>
                  <View style={{ flex: 1 }}>
                    <Text style={type.bodyStrong} numberOfLines={1}>{r.chain ?? t("Magasin à préciser")}</Text>
                    <Text style={type.tiny}>
                      {relativeDate(r.purchased_at ?? r.created_at)} · {tn(r.lines, "{n} ligne", "{n} lignes")}
                    </Text>
                  </View>
                  <Text style={[type.tiny, { color: r.status === "published" ? colors.good : colors.bad }]}>
                    {r.status === "published" ? t("Publié") : t("À finir")}
                  </Text>
                </Pressable>
              ))}
            </View>
          </>
        )}

        <SectionTitle>{t("Réglages")}</SectionTitle>
        <View style={styles.list}>
          <View style={styles.setting}>
            <Text style={type.bodyStrong}>{t("Langue")}</Text>
            <Row style={{ flexWrap: "wrap", marginTop: space.xs }}>
              <Chip label={t("Comme le téléphone")} selected={languageSetting === "auto"} onPress={() => setLanguageSetting("auto")} />
              <Chip label={LANGUAGE_NAMES.fr} selected={languageSetting === "fr"} onPress={() => setLanguageSetting("fr")} />
              <Chip label={LANGUAGE_NAMES.en} selected={languageSetting === "en"} onPress={() => setLanguageSetting("en")} />
            </Row>
          </View>
          <Row style={styles.setting}>
            <View style={{ flex: 1 }}>
              <Text style={type.bodyStrong}>{t("Position de démo")}</Text>
              <Text style={type.tiny}>
                {FORCE_DEMO_LOCATION
                  ? t("Forcée par EXPO_PUBLIC_DEMO_LOCATION.")
                  : t("Fait comme si tu étais à Paris centre, pour tester sans te déplacer.")}
              </Text>
            </View>
            <Switch
              value={useDemoLocation}
              onValueChange={setUseDemoLocation}
              disabled={FORCE_DEMO_LOCATION}
              trackColor={{ true: colors.navy }}
            />
          </Row>
          <View style={styles.setting}>
            <Row style={{ justifyContent: "space-between" }}>
              <Text style={type.bodyStrong}>{t("Où chercher les prix")}</Text>
              <Pressable onPress={() => setPlacePicker(true)} hitSlop={8} accessibilityRole="button" accessibilityLabel={t("Changer le lieu")}>
                <Text style={[type.small, { color: colors.ink, fontFamily: fonts.semibold }]}>{t("Changer")}</Text>
              </Pressable>
            </Row>
            <Text style={type.tiny}>
              {locationMode === "gps"
                ? placeLabel
                  ? t("Ta position ({place})", { place: placeLabel })
                  : t("Ta position")
                : locationMode === "manual"
                  ? t("Ville choisie : {place}", { place: placeLabel ?? "?" })
                  : locationMode === "demo"
                    ? t("Position de démo (Paris centre)")
                    : locationMode === "denied"
                      ? t("Localisation refusée ou indisponible : choisis une ville")
                      : t("Localisation en cours…")}
            </Text>
          </View>
          <ServerSetting />
          <View style={styles.setting}>
            <Text style={type.bodyStrong}>{t("Identifiant anonyme")}</Text>
            <Text style={type.tiny}>{t("{id}. Aucun compte, aucune donnée personnelle.", { id: userId })}</Text>
          </View>
          <View style={[styles.setting, { borderBottomWidth: 0 }]}>
            <Text style={type.bodyStrong}>{t("Version")}</Text>
            <Text style={type.tiny}>
              {t("Pricer {version}", { version: APP_VERSION })}
              {server ? " · " + t("serveur {version}", { version: server.version }) : ""}
            </Text>
          </View>
        </View>
        <Text style={[type.tiny, { marginTop: space.lg }]}>
          {t("Prix : communauté Pricer et Open Prices (Open Food Facts). Magasins : © contributeurs OpenStreetMap. Données sous licence ODbL.")}
        </Text>
      </ScrollView>
      <PlacePicker visible={placePicker} onClose={() => setPlacePicker(false)} />
    </View>
  );
}

/**
 * Serveur : l'API en ligne par défaut (adresse du .env). Pour le serveur maison : l'adresse
 * Wi-Fi du PC ou celle du tunnel. Modifiable sans relancer l'app, avec la clé d'accès.
 */
function ServerSetting() {
  const { serverUrl, setServerUrl, apiKey, setApiKeyOverride, showToast } = useApp();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(serverUrl);
  const [key, setKey] = useState(apiKey);
  const [testing, setTesting] = useState(false);

  function startEditing() {
    setValue(serverUrl);
    setKey(apiKey);
    setEditing(true);
  }

  async function save() {
    const url = value.trim().replace(/\/$/, "");
    if (!/^https?:\/\/.+/.test(url)) {
      showToast(t("L'adresse doit commencer par http:// ou https://"), "error");
      return;
    }
    const previous = { url: serverUrl, key: apiKey };
    setServerUrl(url === API_URL ? null : url);
    setApiKeyOverride(key.trim() === API_KEY ? null : key);
    setTesting(true);
    try {
      const h = await api.health();
      await api.ping(); // la clé est-elle acceptée ?
      showToast(
        h.hosting === "vercel"
          ? t("Serveur joignable (API {version}, en ligne).", { version: h.version })
          : t("Serveur joignable (API {version}).", { version: h.version }),
        "success",
      );
      setEditing(false);
    } catch (e) {
      setServerUrl(previous.url === API_URL ? null : previous.url);
      setApiKeyOverride(previous.key === API_KEY ? null : previous.key);
      const message =
        e instanceof ApiError && e.code === "api_key_required"
          ? t("Serveur joignable, mais la clé d'accès est refusée.")
          : e instanceof Error
            ? e.message
            : t("Serveur injoignable.");
      showToast(message, "error");
    } finally {
      setTesting(false);
    }
  }

  return (
    <View style={styles.setting}>
      <Row style={{ justifyContent: "space-between" }}>
        <Text style={type.bodyStrong}>{t("Serveur")}</Text>
        {!editing && (
          <Pressable onPress={startEditing} hitSlop={8} accessibilityRole="button" accessibilityLabel={t("Modifier le serveur")}>
            <Text style={[type.small, { color: colors.ink, fontFamily: fonts.semibold }]}>{t("Modifier")}</Text>
          </Pressable>
        )}
      </Row>
      {editing ? (
        <View style={{ gap: space.sm, marginTop: space.xs }}>
          <TextInput
            value={value}
            onChangeText={setValue}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            placeholder="https://ton-api.vercel.app"
            placeholderTextColor={colors.muted}
            style={styles.serverInput}
            accessibilityLabel={t("Adresse du serveur")}
          />
          <TextInput
            value={key}
            onChangeText={setKey}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            placeholder={t("Clé d'accès (APP_API_KEY)")}
            placeholderTextColor={colors.muted}
            style={styles.serverInput}
            accessibilityLabel={t("Clé d'accès")}
          />
          <Text style={type.tiny}>
            {t("En ligne : l'adresse Vercel de l'API et sa clé. Serveur maison : l'adresse Wi-Fi du PC (http://192.168…) ou celle du tunnel affichée par « docker compose logs tunnel ».")}
          </Text>
          <Row>
            <Button label={t("Tester et enregistrer")} compact onPress={save} loading={testing} style={{ flex: 1 }} />
            <Button label={t("Annuler")} variant="ghost" compact onPress={() => setEditing(false)} />
          </Row>
          {(serverUrl !== API_URL || apiKey !== API_KEY) && (
            <Button
              label={t("Revenir aux réglages par défaut")}
              variant="ghost"
              compact
              onPress={() => {
                setServerUrl(null);
                setApiKeyOverride(null);
                setEditing(false);
              }}
            />
          )}
        </View>
      ) : (
        <Text style={type.tiny}>
          {serverUrl}
          {apiKey ? " · " + t("clé d'accès enregistrée") : ""}
        </Text>
      )}
    </View>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.statValue}>{value}</Text>
      <Text style={type.tiny}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  level: { backgroundColor: colors.navy, borderRadius: radius.lg, padding: space.lg, gap: space.sm },
  levelName: { fontFamily: fonts.displayHeavy, fontSize: 32, color: colors.promo },
  levelText: { fontFamily: fonts.medium, fontSize: 14, lineHeight: 19, color: "#C5CEE0" },
  bar: { height: 8, borderRadius: 4, backgroundColor: "rgba(255,255,255,0.15)", overflow: "hidden" },
  barFill: { height: "100%", backgroundColor: colors.promo },
  stats: { flexDirection: "row", gap: space.sm, marginTop: space.md },
  reliability: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: space.xs, marginTop: space.md },
  stat: { flex: 1, backgroundColor: colors.surface, borderRadius: radius.md, padding: space.md, gap: 2 },
  statValue: { fontFamily: fonts.displayHeavy, fontSize: 30, color: colors.ink },
  list: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  serverInput: {
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    fontFamily: fonts.medium,
    fontSize: 15,
    color: colors.ink,
  },
  setting: { padding: space.lg, gap: 2, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
});
