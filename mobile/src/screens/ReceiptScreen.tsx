import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import React, { useEffect, useState } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApiError, api } from "../api";
import { AppModal } from "../components/AppModal";
import { ProductPicker } from "../components/ProductPicker";
import { ProofCamera } from "../components/ProofCamera";
import { distance, money } from "../format";
import { formatNumber, locale, t, tn } from "../i18n";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { Receipt, ReceiptLine, Store } from "../types";
import { Button, EmptyState, ErrorBox, Header, IconButton, Loading, PriceTag, ProductThumb, Row } from "../ui";

export function ReceiptScreen({ id }: { id?: number }) {
  const { pop, push, replace, userId, coords, locationMode, refreshLocation, showToast, server } = useApp();
  const insets = useSafeAreaInsets();
  // Lecture des tickets coupée sur ce serveur (pas de clé OCR) : on le dit au lieu d'échouer.
  const unavailable = !id && server?.receipts === false;
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [cameraOpen, setCameraOpen] = useState(!id && !unavailable);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState<ReceiptLine | null>(null);
  const [storePicker, setStorePicker] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    if (id) api.receipt(id, userId).then(setReceipt).catch((e) => setError(e.message));
  }, [id, userId]);

  async function read(uri: string) {
    setCameraOpen(false);
    setReading(true);
    setError(null);
    try {
      const here = locationMode === "gps" ? await refreshLocation() : undefined;
      const created = await api.uploadReceipt(userId, uri, here);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      // L'identifiant passe dans la route : on retrouve le ticket après un détour (création de produit…)
      replace({ name: "receipt", id: created.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Le ticket n'a pas pu être lu."));
    } finally {
      setReading(false);
    }
  }

  async function updateLine(line: ReceiptLine, data: { ean?: string; clear_product?: boolean; status?: "pending" | "ignored" }) {
    if (!receipt) return;
    try {
      setReceipt(await api.updateReceiptLine(receipt.id, line.id, userId, data));
    } catch (e) {
      if (e instanceof ApiError && e.code === "product_not_found" && data.ean) {
        showToast(t("Produit inconnu : ajoute-le, puis associe-le à la ligne."), "info");
        push({ name: "createProduct", ean: data.ean });
        return;
      }
      showToast(e instanceof Error ? e.message : t("Modification impossible."), "error");
    }
  }

  async function chooseStore(store: Store) {
    setStorePicker(false);
    if (!receipt) return;
    try {
      setReceipt(await api.updateReceipt(receipt.id, userId, { store_id: store.id }));
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("Magasin non enregistré."), "error");
    }
  }

  async function publish() {
    if (!receipt) return;
    setPublishing(true);
    try {
      const r = await api.publishReceipt(receipt.id, userId);
      setReceipt(r);
      setDone(r.message ?? t("Prix publiés."));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("Publication impossible."), "error");
    } finally {
      setPublishing(false);
    }
  }

  const toPublish = receipt?.lines.filter((l) => l.status === "pending" && l.product && !l.is_weighted).length ?? 0;
  const toReview = receipt?.lines.filter((l) => l.status === "pending" && !l.product).length ?? 0;
  // Prix du ticket dans la monnaie du magasin
  const currency = receipt?.store?.currency ?? "EUR";

  return (
    <View style={styles.screen}>
      <Header
        title={t("Ticket de caisse")}
        subtitle={
          receipt
            ? [receipt.purchased_at && new Date(receipt.purchased_at).toLocaleDateString(locale()),
               receipt.total != null && t("total {amount}", { amount: money(receipt.total, currency) })].filter(Boolean).join(" · ") || undefined
            : undefined
        }
        onBack={pop}
      />

      {unavailable ? (
        <EmptyState
          icon="receipt-outline"
          title={t("Bientôt disponible")}
          text={t("La lecture des tickets de caisse n'est pas encore activée sur le serveur. En attendant, scanne tes produits un par un.")}
          action={<Button label={t("Revenir")} variant="secondary" onPress={pop} />}
        />
      ) : reading ? (
        <Loading text={t("Lecture du ticket… quelques secondes.")} />
      ) : error && !receipt ? (
        <View style={{ padding: space.lg, gap: space.md }}>
          <ErrorBox message={error} />
          <Button label={t("Reprendre la photo")} icon="camera" onPress={() => setCameraOpen(true)} />
        </View>
      ) : !receipt ? (
        <EmptyState
          icon="receipt-outline"
          title={t("Un ticket, des dizaines de prix")}
          text={t("Photographie ton ticket de caisse : on lit chaque ligne, tu valides, et tous les prix sont partagés d'un coup. La photo reste privée.")}
          action={<Button label={t("Photographier le ticket")} icon="camera" onPress={() => setCameraOpen(true)} />}
        />
      ) : done ? (
        <EmptyState
          icon="checkmark-circle-outline"
          title={t("Merci !")}
          text={done}
          action={
            <View style={{ gap: space.sm }}>
              <Button label={t("Scanner un autre ticket")} icon="camera" onPress={() => replace({ name: "receipt" })} />
              <Button label={t("Terminé")} variant="secondary" onPress={pop} />
            </View>
          }
        />
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.body}>
            {/* Magasin */}
            <Pressable onPress={() => setStorePicker(true)} style={[styles.store, !receipt.store && styles.storeMissing]}>
              <Ionicons name="storefront-outline" size={22} color={receipt.store ? colors.ink : colors.bad} />
              <View style={{ flex: 1 }}>
                <Text style={type.bodyStrong}>
                  {receipt.store ? receipt.store.chain : t("Dans quel magasin ?")}
                </Text>
                <Text style={type.tiny} numberOfLines={1}>
                  {receipt.store
                    ? [receipt.store.name !== receipt.store.chain ? receipt.store.name : null, receipt.store.city].filter(Boolean).join(", ")
                    : receipt.detected_chain
                      ? t("Enseigne lue sur le ticket : {chain}. Choisis le magasin exact.", { chain: receipt.detected_chain })
                      : t("Choisis le magasin pour publier les prix.")}
                </Text>
              </View>
              <Text style={styles.change}>{receipt.store ? t("Changer") : t("Choisir")}</Text>
            </Pressable>

            {receipt.warning && (
              <View style={styles.warning}>
                <Ionicons name="alert-circle-outline" size={18} color={colors.inkSoft} />
                <Text style={[type.small, { flex: 1, color: colors.inkSoft }]}>{receipt.warning}</Text>
              </View>
            )}

            <Text style={[type.small, { marginTop: space.lg, marginBottom: space.sm }]}>
              {tn(receipt.counts.lines, "{n} ligne lue", "{n} lignes lues")}
              {toReview ? " · " + t("{n} à associer", { n: toReview }) : ""}.{" "}
              {t("Vérifie les produits reconnus, associe les autres ou ignore-les.")}
            </Text>

            <View style={styles.lines}>
              {receipt.lines.map((line) => (
                <LineRow
                  key={line.id}
                  line={line}
                  currency={currency}
                  onPick={() => setPicking(line)}
                  onIgnore={() => updateLine(line, { status: "ignored" })}
                  onRestore={() => updateLine(line, { status: "pending" })}
                />
              ))}
            </View>

            <Text style={[type.tiny, { marginTop: space.lg }]}>
              {t("Seuls les prix sont partagés : la photo du ticket n'est jamais publiée.")}
            </Text>
          </ScrollView>

          <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
            <Button
              label={toPublish ? tn(toPublish, "Publier {n} prix", "Publier {n} prix") : t("Rien à publier pour l'instant")}
              icon="checkmark"
              onPress={publish}
              loading={publishing}
              disabled={!toPublish || !receipt.store}
            />
            {!receipt.store && toPublish > 0 && (
              <Text style={[type.tiny, { textAlign: "center", color: colors.bad }]}>{t("Choisis d'abord le magasin.")}</Text>
            )}
          </View>
        </>
      )}

      <ProofCamera mode="receipt" visible={cameraOpen} onClose={() => { setCameraOpen(false); if (!receipt) pop(); }} onCapture={read} />
      <ProductPicker
        visible={!!picking}
        label={picking?.label ?? ""}
        price={picking?.effective_unit_price ?? 0}
        currency={currency}
        onClose={() => setPicking(null)}
        onIgnore={() => {
          if (picking) updateLine(picking, { status: "ignored" });
          setPicking(null);
        }}
        onPick={(ean) => {
          if (picking) updateLine(picking, { ean });
          setPicking(null);
        }}
      />
      <StorePicker visible={storePicker} coords={coords} onClose={() => setStorePicker(false)} onPick={chooseStore} />
    </View>
  );
}

function LineRow({
  line,
  currency,
  onPick,
  onIgnore,
  onRestore,
}: {
  line: ReceiptLine;
  currency: string;
  onPick: () => void;
  onIgnore: () => void;
  onRestore: () => void;
}) {
  const muted = line.status === "ignored";
  return (
    <View style={[styles.line, muted && { opacity: 0.55 }]}>
      <Row style={{ alignItems: "flex-start" }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={styles.receiptText} numberOfLines={2}>{line.label}</Text>
          <Text style={type.tiny}>
            {line.is_weighted
              ? `${formatNumber(line.quantity)} kg × ${money(line.unit_price, currency)}/kg` // i18n-ignore
              : line.quantity > 1
                ? `${line.quantity} × ${money(line.unit_price, currency)}`
                : t("1 article")}
            {line.discount ? ` · ${line.discount_label ?? t("remise")} −${money(line.discount, currency)}` : ""}
          </Text>
        </View>
        <PriceTag
          value={line.is_weighted ? line.line_total : line.effective_unit_price}
          currency={currency}
          size="sm"
          tone={muted ? "muted" : "ink"}
        />
      </Row>

      {line.status === "published" ? (
        <Row style={styles.matchRow}>
          <Ionicons name="checkmark-circle" size={18} color={colors.good} />
          <Text style={[type.small, { color: colors.good, flex: 1 }]} numberOfLines={1}>
            {t("Publié : {product}", { product: line.product?.name })}
          </Text>
        </Row>
      ) : line.is_weighted ? (
        <Text style={[type.tiny, styles.matchRow]}>{t("Article au poids : bientôt pris en charge.")}</Text>
      ) : muted ? (
        <Row style={styles.matchRow}>
          <Text style={[type.tiny, { flex: 1 }]}>{t("Ligne ignorée")}</Text>
          <Button label={t("Rétablir")} variant="ghost" compact onPress={onRestore} />
        </Row>
      ) : line.product ? (
        <Pressable onPress={onPick} style={styles.matchRow}>
          <ProductThumb uri={line.product.image_url} size={32} />
          <View style={{ flex: 1 }}>
            <Text style={type.bodyStrong} numberOfLines={1}>{line.product.name}</Text>
            <Text style={[type.tiny, line.match_source === "fuzzy" && { color: colors.inkSoft }]}>
              {line.match_source === "mapping"
                ? t("Reconnu grâce à la communauté")
                : line.match_source === "fuzzy"
                  ? t("Suggestion : vérifie")
                  : t("Associé par toi")}
            </Text>
          </View>
          <Text style={styles.change}>{t("Changer")}</Text>
        </Pressable>
      ) : (
        <Row style={styles.matchRow}>
          <Button label={t("Associer un produit")} icon="link-outline" compact onPress={onPick} style={{ flex: 1 }} />
          <IconButton icon="eye-off-outline" label={t("Ignorer cette ligne")} onPress={onIgnore} size={40} />
        </Row>
      )}
    </View>
  );
}

function StorePicker({
  visible,
  coords,
  onClose,
  onPick,
}: {
  visible: boolean;
  coords: { latitude: number; longitude: number };
  onClose: () => void;
  onPick: (s: Store) => void;
}) {
  const insets = useSafeAreaInsets();
  const [stores, setStores] = useState<Store[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setStores(null);
    api.nearbyStores(coords, 5).then(setStores).catch((e) => setError(e.message));
  }, [visible, coords]);

  return (
    <AppModal visible={visible} onClose={onClose}>
      <View style={[styles.screen, Platform.OS === "android" && { paddingTop: insets.top }]}>
        <View style={styles.pickerHead}>
          <Text style={[type.heading, { flex: 1 }]}>{t("Magasin du ticket")}</Text>
          <IconButton icon="close" label={t("Fermer")} onPress={onClose} />
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {error && <ErrorBox message={error} />}
          {!stores && !error && <Loading />}
          {stores?.length === 0 && <Text style={type.small}>{t("Aucun magasin connu à moins de 5 km de ta position.")}</Text>}
          <View style={styles.lines}>
            {stores?.map((s) => (
              <Pressable key={s.id} onPress={() => onPick(s)} style={styles.storeRow}>
                <View style={{ flex: 1 }}>
                  <Text style={type.bodyStrong}>{s.chain}</Text>
                  <Text style={type.tiny} numberOfLines={1}>
                    {[s.name !== s.chain ? s.name : null, s.city].filter(Boolean).join(", ")}
                  </Text>
                </View>
                <Text style={type.small}>{distance(s.distance_km)}</Text>
              </Pressable>
            ))}
          </View>
        </ScrollView>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  store: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: space.lg,
  },
  storeMissing: { borderWidth: 1, borderColor: colors.bad, backgroundColor: colors.badSoft },
  change: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
  warning: {
    flexDirection: "row",
    gap: space.sm,
    marginTop: space.md,
    padding: space.md,
    borderRadius: radius.md,
    backgroundColor: colors.navySoft,
  },
  lines: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  line: { padding: space.lg, gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  // Le libellé est affiché tel qu'imprimé sur le ticket
  receiptText: { fontFamily: fonts.semibold, fontSize: 14, letterSpacing: 0.6, color: colors.inkSoft },
  matchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    backgroundColor: colors.surfaceAlt,
    borderRadius: radius.md,
    padding: space.sm,
  },
  footer: { padding: space.lg, paddingTop: space.md, gap: space.xs, borderTopWidth: 1, borderTopColor: colors.line },
  pickerHead: {
    flexDirection: "row",
    alignItems: "center",
    padding: space.lg,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    marginBottom: space.md,
  },
  storeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
