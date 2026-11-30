import Ionicons from "@expo/vector-icons/Ionicons";
import React, { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApiError, api } from "../api";
import { DealRow } from "../components/DealCard";
import { InstallHint } from "../components/InstallHint";
import { PlacePicker } from "../components/PlacePicker";
import { APP_NAME } from "../config";
import { distance, isValidBarcode, promotionName, relativeDate } from "../format";
import { t, tn } from "../i18n";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { Deal, RecentObservation } from "../types";
import { Button, PriceTag, ProductThumb, PromoSticker, Row, SectionTitle } from "../ui";

export function HomeScreen() {
  const { push, setTab, recent, coords, userId, locationMode, placeLabel, around, server, online, pendingCount, flushOutbox } =
    useApp();
  const insets = useSafeAreaInsets();
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [placePicker, setPlacePicker] = useState(false);
  const [sending, setSending] = useState(false);
  const [feed, setFeed] = useState<RecentObservation[]>([]);
  const [feedIsLocal, setFeedIsLocal] = useState(false);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [deals, setDeals] = useState<Deal[] | null>(null);
  // Anti-gaspi : seulement avec une vraie position (GPS, ville choisie ou démo).
  const dealsHere = locationMode !== "pending" && locationMode !== "denied";

  useEffect(() => {
    if (!dealsHere || !userId) return;
    let cancelled = false;
    api
      .deals(coords, { radiusKm: 5, userId, limit: 3 })
      .then((rows) => !cancelled && setDeals(rows))
      .catch(() => !cancelled && setDeals(null));
    return () => {
      cancelled = true;
    };
  }, [coords.latitude, coords.longitude, dealsHere, userId, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  // Prix autour de toi d'abord ; s'il n'y en a aucun (ou sans position), les derniers prix
  // relevés partout. C'est aussi le premier appel au serveur : s'il échoue, on le dit tout de suite.
  useEffect(() => {
    if (locationMode === "pending") return;
    let cancelled = false;
    (locationMode === "denied" ? Promise.resolve([] as RecentObservation[]) : api.recentObservations(8, coords))
      .then(async (local) => {
        const rows = local.length ? local : await api.recentObservations(6);
        if (!cancelled) {
          setFeedIsLocal(local.length > 0);
          setFeed(rows);
          setServerProblem(null);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setFeed([]);
        const blocking = e instanceof ApiError && ["network", "tunnel_down", "api_key_required"].includes(e.code);
        setServerProblem(blocking ? e.message : null);
      });
    return () => {
      cancelled = true;
    };
  }, [coords.latitude, coords.longitude, locationMode === "pending", locationMode === "denied", attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  function searchCode() {
    const clean = code.replace(/\D/g, "");
    if (!isValidBarcode(clean)) {
      setCodeError(t("Ce code ne correspond à aucun code-barres. Vérifie les chiffres (13 en général)."));
      return;
    }
    setCodeError(null);
    setCode("");
    push({ name: "product", ean: clean });
  }

  const locationText =
    placeLabel ?? (locationMode === "gps" ? t("Position trouvée") : locationMode === "pending" ? t("Localisation…") : t("Choisir une ville"));

  async function sendPending() {
    setSending(true);
    await flushOutbox();
    setSending(false);
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={{ paddingTop: insets.top + space.md, paddingBottom: space.xxl }}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.pad}>
        <Row style={{ justifyContent: "space-between" }}>
          <Text style={styles.brand}>{APP_NAME}</Text>
          <Pressable
            onPress={() => setPlacePicker(true)}
            style={styles.place}
            accessibilityRole="button"
            accessibilityLabel={t("Lieu des prix : {place}. Changer", { place: locationText })}
          >
            <Ionicons
              name={locationMode === "gps" ? "location" : locationMode === "manual" ? "business-outline" : "location-outline"}
              size={15}
              color={locationMode === "gps" ? colors.good : locationMode === "manual" ? colors.ink : colors.muted}
            />
            <Text style={[type.tiny, { color: colors.ink }]} numberOfLines={1}>
              {locationText}
            </Text>
          </Pressable>
        </Row>

        <Text style={styles.lead}>{t("Le vrai prix, dans les magasins autour de toi.")}</Text>

        {locationMode === "denied" && (
          <View style={styles.ask}>
            <View style={styles.askIcon}>
              <Ionicons name="location-outline" size={22} color={colors.ink} />
            </View>
            <View style={{ flex: 1, gap: space.sm }}>
              <Text style={type.bodyStrong}>{t("Où fais-tu tes courses ?")}</Text>
              <Text style={type.small}>{t("Ta position n'est pas disponible. Choisis ta ville pour voir les magasins et les prix autour.")}</Text>
              <Button label={t("Choisir ma ville")} icon="search" compact onPress={() => setPlacePicker(true)} style={{ alignSelf: "flex-start" }} />
            </View>
          </View>
        )}

        {pendingCount > 0 && (
          <View style={styles.pending} accessibilityLiveRegion="polite">
            <Ionicons name="time-outline" size={20} color={colors.ink} />
            <View style={{ flex: 1, gap: space.sm }}>
              <Text style={type.small}>
                <Text style={{ fontFamily: fonts.semibold, color: colors.ink }}>
                  {tn(pendingCount, "{n} relevé en attente d'envoi.", "{n} relevés en attente d'envoi.")}
                </Text>{" "}
                {online
                  ? tn(pendingCount, "Il part automatiquement.", "Ils partent automatiquement.")
                  : tn(pendingCount, "Il partira dès que le réseau revient.", "Ils partiront dès que le réseau revient.")}
              </Text>
              {online && (
                <Button label={t("Envoyer maintenant")} variant="secondary" compact loading={sending} onPress={sendPending} style={{ alignSelf: "flex-start" }} />
              )}
            </View>
          </View>
        )}

        {serverProblem && online && (
          <View style={styles.serverProblem} accessibilityLiveRegion="polite">
            <Ionicons name="cloud-offline-outline" size={20} color={colors.bad} />
            <View style={{ flex: 1, gap: space.sm }}>
              <Text style={[type.small, { color: colors.bad }]}>{serverProblem}</Text>
              <Row>
                <Button label={t("Réessayer")} variant="secondary" compact onPress={() => setAttempt((n) => n + 1)} />
                <Button label={t("Réglages du serveur")} variant="ghost" compact onPress={() => setTab("me")} />
              </Row>
            </View>
          </View>
        )}

        {/* Action principale */}
        <Pressable
          onPress={() => push({ name: "scanner", mode: "lookup" })}
          style={({ pressed }) => [styles.scan, pressed && { opacity: 0.92 }]}
          accessibilityRole="button"
          accessibilityLabel={t("Scanner un produit")}
        >
          <View style={styles.barcode}>
            {[3, 1, 2, 1, 3, 2, 1, 1, 3, 1, 2, 2, 1, 3, 1].map((w, i) => (
              <View key={i} style={{ width: w * 2, height: "100%", backgroundColor: i % 2 ? "transparent" : colors.white }} />
            ))}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.scanTitle}>{t("Scanner un produit")}</Text>
            <Text style={styles.scanSub}>{t("et voir où il est le moins cher")}</Text>
          </View>
          <Ionicons name="arrow-forward" size={26} color={colors.promo} />
        </Pressable>

        {/* Saisie manuelle */}
        <View style={styles.codeRow}>
          <TextInput
            value={code}
            onChangeText={(value) => {
              setCode(value);
              setCodeError(null);
            }}
            placeholder={t("Ou tape le code-barres")}
            placeholderTextColor={colors.muted}
            keyboardType="number-pad"
            returnKeyType="search"
            onSubmitEditing={searchCode}
            style={styles.codeInput}
            maxLength={14}
            accessibilityLabel={t("Code-barres")}
          />
          <Pressable onPress={searchCode} style={styles.codeGo} accessibilityRole="button" accessibilityLabel={t("Chercher ce code")}>
            <Ionicons name="search" size={20} color={colors.white} />
          </Pressable>
        </View>
        {codeError && <Text style={[type.tiny, { color: colors.bad, marginTop: space.xs }]}>{codeError}</Text>}

        {/* Ticket de caisse (seulement si le serveur sait les lire) */}
        {server?.receipts && (
          <Pressable onPress={() => push({ name: "receipt" })} style={styles.listCard} accessibilityRole="button">
            <View style={[styles.listIcon, { backgroundColor: colors.navySoft }]}>
              <Ionicons name="receipt-outline" size={22} color={colors.ink} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={type.bodyStrong}>{t("Scanner un ticket de caisse")}</Text>
              <Text style={type.small}>{t("Tous les prix de tes courses partagés en une photo.")}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={colors.muted} />
          </Pressable>
        )}

        {/* Liste */}
        <Pressable
          onPress={() => setTab("list")}
          style={[styles.listCard, server?.receipts && { marginTop: space.md }]}
          accessibilityRole="button"
        >
          <View style={styles.listIcon}>
            <Ionicons name="cart-outline" size={22} color={colors.ink} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={type.bodyStrong}>{t("Avant de partir faire les courses")}</Text>
            <Text style={type.small}>{t("Mets tes produits dans ta liste, on te dit dans quel magasin aller.")}</Text>
          </View>
          <Ionicons name="chevron-forward" size={20} color={colors.muted} />
        </Pressable>

        {locationMode === "demo" && (
          <Pressable onPress={() => setTab("me")} style={styles.notice} accessibilityRole="button">
            <Ionicons name="information-circle-outline" size={20} color={colors.inkSoft} />
            <Text style={[type.small, { flex: 1, color: colors.inkSoft }]}>
              {t("Position de démo active : les prix sont calculés autour de Paris centre. Désactivable dans l'onglet Moi.")}
            </Text>
          </Pressable>
        )}

        <InstallHint />
      </View>

      {dealsHere && deals && deals.length > 0 && (
        <View style={styles.pad}>
          <SectionTitle
            right={
              <Pressable onPress={() => push({ name: "deals" })} hitSlop={8} accessibilityRole="button">
                <Text style={styles.more}>{t("Tout voir")}</Text>
              </Pressable>
            }
          >
            {t("Anti-gaspi {around}", { around })}
          </SectionTitle>
          <View style={styles.feed}>
            {deals.map((d) => (
              <DealRow key={d.id} deal={d} onPress={() => push({ name: "deals" })} />
            ))}
          </View>
        </View>
      )}
      {dealsHere && deals && deals.length === 0 && (
        <View style={styles.pad}>
          <Pressable onPress={() => push({ name: "deals" })} style={styles.antiGaspi} accessibilityRole="button">
            <View style={styles.leaf}>
              <Ionicons name="leaf-outline" size={22} color={colors.good} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={type.bodyStrong}>{t("Anti-gaspi")}</Text>
              <Text style={type.small}>{t("Un produit à date courte en promo ? Partage-le : les autres le verront pendant 48 h.")}</Text>
            </View>
            <Ionicons name="chevron-forward" size={20} color={colors.muted} />
          </Pressable>
        </View>
      )}

      {recent.length > 0 && (
        <>
          <View style={styles.pad}>
            <SectionTitle>{t("Vus récemment")}</SectionTitle>
          </View>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.recent}>
            {recent.map((p) => (
              <Pressable key={p.ean} onPress={() => push({ name: "product", ean: p.ean })} style={styles.recentItem}>
                <ProductThumb uri={p.image_url} size={64} />
                <Text style={[type.tiny, { color: colors.ink }]} numberOfLines={2}>
                  {p.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </>
      )}

      {feed.length > 0 && (
        <View style={styles.pad}>
          <SectionTitle>{feedIsLocal ? t("Prix relevés {around}", { around }) : t("Derniers prix relevés")}</SectionTitle>
          <View style={styles.feed}>
            {feed.map((o) => (
              <Pressable key={o.id} onPress={() => push({ name: "product", ean: o.ean })} style={styles.feedRow}>
                <ProductThumb uri={o.image_url} size={40} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={type.bodyStrong} numberOfLines={1}>{o.product}</Text>
                  <Text style={type.tiny} numberOfLines={1}>
                    {o.chain}
                    {o.city ? `, ${o.city}` : ""}
                    {o.distance_km != null ? ` · ${distance(o.distance_km)}` : ""} · {relativeDate(o.observed_at)}
                  </Text>
                </View>
                <View style={{ alignItems: "flex-end", gap: 2 }}>
                  <PriceTag value={o.price} currency={o.currency} size="sm" />
                  {o.promotion ? <PromoSticker label={promotionName(o.promotion_type, o.promotion)} small /> : null}
                </View>
              </Pressable>
            ))}
          </View>
        </View>
      )}

      <PlacePicker visible={placePicker} onClose={() => setPlacePicker(false)} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  pad: { paddingHorizontal: space.lg },
  brand: { fontFamily: fonts.displayHeavy, fontSize: 34, color: colors.ink, letterSpacing: -0.5 },
  place: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: colors.surface,
    borderRadius: radius.pill,
    paddingHorizontal: space.md,
    paddingVertical: 6,
    maxWidth: 190,
  },
  lead: { ...type.body, color: colors.inkSoft, marginTop: space.xs, marginBottom: space.xl },
  scan: {
    backgroundColor: colors.navy,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    paddingVertical: space.xl,
    flexDirection: "row",
    alignItems: "center",
    gap: space.lg,
  },
  barcode: { flexDirection: "row", gap: 2, height: 52 },
  scanTitle: { fontFamily: fonts.display, fontSize: 26, lineHeight: 28, color: colors.white },
  scanSub: { fontFamily: fonts.medium, fontSize: 15, color: "#B9C3DA" },
  codeRow: {
    flexDirection: "row",
    marginTop: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    overflow: "hidden",
  },
  codeInput: { flex: 1, paddingHorizontal: space.md, paddingVertical: 14, fontFamily: fonts.medium, fontSize: 16, color: colors.ink },
  codeGo: { width: 54, alignItems: "center", justifyContent: "center", backgroundColor: colors.inkSoft },
  listCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    marginTop: space.xl,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  listIcon: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
  },
  serverProblem: {
    flexDirection: "row",
    gap: space.sm,
    marginBottom: space.lg,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.badSoft,
  },
  ask: {
    flexDirection: "row",
    gap: space.md,
    marginBottom: space.lg,
    padding: space.lg,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.promo,
  },
  askIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
  },
  pending: {
    flexDirection: "row",
    gap: space.sm,
    marginBottom: space.lg,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.navySoft,
  },
  notice: {
    flexDirection: "row",
    gap: space.sm,
    marginTop: space.md,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.navySoft,
  },
  recent: { paddingHorizontal: space.lg, gap: space.md },
  more: { fontFamily: fonts.semibold, fontSize: 15, color: colors.ink },
  antiGaspi: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    marginTop: space.xl,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  leaf: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.goodSoft,
    alignItems: "center",
    justifyContent: "center",
  },
  feed: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  feedRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  recentItem: { width: 84, gap: space.xs },
});
