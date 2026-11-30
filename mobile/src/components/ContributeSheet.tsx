import Ionicons from "@expo/vector-icons/Ionicons";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Haptics from "expo-haptics";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApiError, api, isNetworkError, type ObservationInput } from "../api";
import { currencyDigits, currencySymbol, distance, haversineKm, parsePrice, PROMO_TYPES } from "../format";
import { formatNumber, t } from "../i18n";
import { enqueue, newRef } from "../outbox";
import { persistablePhoto } from "../photo";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { Coords, Product, PromotionType, Store } from "../types";
import { Button, Chip, ErrorBox, IconButton, Loading, ProductThumb, Row } from "../ui";
import { AppModal } from "./AppModal";
import { ProofCamera } from "./ProofCamera";

/** Derniers magasins chargés : en magasin sans réseau, on peut quand même choisir le sien. */
const STORES_CACHE = "pricer.lastStores";
const STORES_CACHE_MAX_KM = 2;
const STORES_CACHE_MAX_DAYS = 14;

type CachedStores = { coords: Coords; stores: Store[]; savedAt: number };

async function cachedStoresNear(here: Coords): Promise<Store[] | null> {
  try {
    const raw = await AsyncStorage.getItem(STORES_CACHE);
    if (!raw) return null;
    const cached = JSON.parse(raw) as CachedStores;
    const fresh = Date.now() - cached.savedAt < STORES_CACHE_MAX_DAYS * 86_400_000;
    const near = haversineKm(here, cached.coords) <= STORES_CACHE_MAX_KM;
    return fresh && near && cached.stores.length ? cached.stores : null;
  } catch {
    return null;
  }
}

const HERE_KM = 0.3;

export function ContributeSheet({
  product,
  visible,
  onClose,
  onDone,
  preferredStoreId,
  initialPromo,
}: {
  product: Product;
  visible: boolean;
  onClose: () => void;
  onDone: () => void;
  preferredStoreId?: number;
  /** Promo déjà choisie à l'ouverture (« Date courte » quand on signale un bon plan anti-gaspi) */
  initialPromo?: PromotionType;
}) {
  const { userId, coords, locateNow, showToast } = useApp();
  const insets = useSafeAreaInsets();
  const [stores, setStores] = useState<Store[] | null>(null);
  const [storesError, setStoresError] = useState<string | null>(null);
  const [showAllStores, setShowAllStores] = useState(false);
  const [storeId, setStoreId] = useState<number | null>(null);
  const [price, setPrice] = useState("");
  const [promo, setPromo] = useState(false);
  const [promoType, setPromoType] = useState<PromotionType>("sale");
  const [regular, setRegular] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Position GPS du moment (vérification « sur place ») ; null si refusée ou indisponible.
  const [gps, setGps] = useState<Coords | null>(null);
  const [storesFromCache, setStoresFromCache] = useState(false);
  const ref = useRef(newRef());

  function choose(list: Store[]) {
    setStores(list);
    const preferred = list.find((s) => s.id === preferredStoreId);
    setStoreId(preferred?.id ?? list[0]?.id ?? null);
  }

  async function loadStores() {
    setStores(null);
    setStoresError(null);
    setStoresFromCache(false);
    const position = await locateNow();
    setGps(position);
    const here = position ?? coords;
    try {
      const list = await api.nearbyStores(here);
      choose(list);
      AsyncStorage.setItem(STORES_CACHE, JSON.stringify({ coords: here, stores: list, savedAt: Date.now() } satisfies CachedStores)).catch(
        () => {},
      );
    } catch (e) {
      const cached = isNetworkError(e) ? await cachedStoresNear(here) : null;
      if (cached) {
        choose(cached);
        setStoresFromCache(true);
      } else {
        setStoresError(e instanceof Error ? e.message : t("Magasins indisponibles."));
      }
    }
  }

  useEffect(() => {
    if (visible) {
      ref.current = newRef();
      setPrice("");
      setPromo(!!initialPromo);
      setPromoType(initialPromo ?? "sale");
      setRegular("");
      setPhoto(null);
      setError(null);
      setShowAllStores(false);
      loadStores();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const shownStores = useMemo(() => {
    if (!stores) return [];
    if (showAllStores) return stores;
    const first = stores.slice(0, 4);
    const selected = stores.find((s) => s.id === storeId);
    return selected && !first.includes(selected) ? [...first, selected] : first;
  }, [stores, showAllStores, storeId]);

  // Prix dans la monnaie du magasin choisi (CHF à Genève, € en France…)
  const currency = stores?.find((s) => s.id === storeId)?.currency ?? "EUR";
  const digits = Math.min(currencyDigits(currency), 2);
  const parsed = parsePrice(price, currency);
  const parsedRegular = regular ? parsePrice(regular, currency) : null;
  const clearance = promo && promoType === "clearance";
  // Prix barré : doit être plus élevé que le prix affiché (sinon le serveur le refuse).
  const regularTooLow = promo && !!parsed && !!parsedRegular && Number(parsedRegular) <= Number(parsed);
  const discount =
    promo && parsed && parsedRegular && !regularTooLow ? Math.round((1 - Number(parsed) / Number(parsedRegular)) * 100) : null;
  const canPublish = !!parsed && !!storeId && !saving && !regularTooLow;

  /** Pas de réseau : le relevé est gardé et partira tout seul (avec l'heure du relevé). */
  async function keepForLater(input: Omit<ObservationInput, "observed_at" | "client_ref">) {
    const store = stores?.find((s) => s.id === input.store_id);
    let kept: string | null = null;
    try {
      kept = photo ? await persistablePhoto(photo) : null;
    } catch {
      kept = null;
    }
    const { photosDropped } = await enqueue({
      ref: ref.current,
      observedAt: new Date().toISOString(),
      input,
      photo: kept,
      productName: product.name,
      storeName: store?.chain ?? t("magasin"),
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    showToast(
      photosDropped || (photo && !kept)
        ? t("Pas de réseau : ton relevé partira dès que possible (sans photo, mémoire pleine).")
        : t("Pas de réseau : ton relevé est gardé et partira tout seul dès que possible."),
      "info",
    );
    onDone();
  }

  async function publish() {
    if (!parsed || !storeId) return;
    setSaving(true);
    setError(null);
    const input = {
      ean: product.ean,
      store_id: storeId,
      price: parsed,
      user_id: userId,
      latitude: gps?.latitude,
      longitude: gps?.longitude,
      is_promotion: promo,
      promotion_type: promo ? promoType : null,
      regular_price: promo ? parsedRegular : null,
    };
    try {
      const result = await api.createObservation({ ...input, client_ref: ref.current });
      let message = result.message;
      if (photo) {
        try {
          await api.uploadProof(result.id, userId, photo);
          message = result.flagged
            ? result.message
            : clearance
              ? t("Merci ! Ton bon plan et la photo de l'étiquette sont en ligne.")
              : t("Merci ! Ton prix et sa photo sont en ligne.");
        } catch {
          message = t("Prix publié, mais la photo n'a pas pu être envoyée.");
        }
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      showToast(message, result.flagged ? "info" : "success");
      onDone();
    } catch (e) {
      if (isNetworkError(e)) {
        await keepForLater(input).catch(() => setError(t("Pas de réseau, et le relevé n'a pas pu être gardé. Réessaie.")));
        return;
      }
      setError(e instanceof ApiError || e instanceof Error ? e.message : t("Le prix n'a pas pu être publié."));
    } finally {
      setSaving(false);
    }
  }

  return (
    <AppModal visible={visible} onClose={onClose}>
      <KeyboardAvoidingView style={styles.sheet} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={[styles.head, Platform.OS === "android" && { paddingTop: insets.top + space.md }]}>
          <ProductThumb uri={product.image_url} size={44} />
          <View style={{ flex: 1 }}>
            <Text style={type.heading}>{clearance ? t("Bon plan anti-gaspi") : t("Relever un prix")}</Text>
            <Text style={type.small} numberOfLines={1}>
              {product.name}
              {product.quantity ? ` · ${product.quantity}` : ""}
            </Text>
          </View>
          <IconButton icon="close" label={t("Fermer")} onPress={onClose} />
        </View>

        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <Text style={styles.label}>{t("Dans quel magasin ?")}</Text>
          {storesError ? (
            <ErrorBox message={storesError} onRetry={loadStores} />
          ) : !stores ? (
            <Loading text={t("Recherche des magasins autour de toi…")} />
          ) : stores.length === 0 ? (
            <Text style={type.small}>
              {t("Aucun magasin connu à moins de 3 km. Rapproche-toi du magasin ou vérifie ta position.")}
            </Text>
          ) : (
            <View style={styles.storeList}>
              {shownStores.map((s) => {
                const selected = s.id === storeId;
                const here = (s.distance_km ?? 99) <= HERE_KM && !!gps && !storesFromCache;
                return (
                  <Pressable
                    key={s.id}
                    onPress={() => setStoreId(s.id)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    style={[styles.storeRow, selected && styles.storeRowSelected]}
                  >
                    <Ionicons
                      name={selected ? "radio-button-on" : "radio-button-off"}
                      size={22}
                      color={selected ? colors.navy : colors.muted}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={type.bodyStrong} numberOfLines={1}>
                        {s.chain}
                      </Text>
                      <Text style={type.tiny} numberOfLines={1}>
                        {s.name !== s.chain ? `${s.name} · ` : ""}
                        {distance(s.distance_km)}
                      </Text>
                    </View>
                    {here && (
                      <View style={styles.hereBadge}>
                        <Text style={styles.hereText}>{t("Tu es ici")}</Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
              {stores.length > shownStores.length && (
                <Button label={t("Voir les {n} magasins", { n: stores.length })} variant="ghost" compact onPress={() => setShowAllStores(true)} />
              )}
            </View>
          )}

          <Text style={styles.label}>{t("Prix affiché")}</Text>
          <View style={[styles.priceBox, promo && { backgroundColor: colors.promo }]}>
            <TextInput
              value={price}
              onChangeText={setPrice}
              placeholder={formatNumber(0, digits)}
              placeholderTextColor={promo ? "#8C7A2E" : "#AAB2C3"}
              keyboardType={digits === 0 ? "number-pad" : "decimal-pad"}
              style={[styles.priceInput, promo && { color: colors.promoInk }]}
              maxLength={10}
              accessibilityLabel={t("Prix affiché ({currency})", { currency })}
            />
            <Text style={[styles.euro, promo && { color: colors.promoInk }, currencySymbol(currency).length > 1 && { fontSize: 24 }]}>
              {currencySymbol(currency)}
            </Text>
          </View>
          {price.length > 0 && !parsed && (
            <Text style={[type.tiny, { color: colors.bad }]}>
              {t("Écris un prix comme {example}", { example: digits === 0 ? formatNumber(420) : formatNumber(4.19, 2) })}
            </Text>
          )}

          <Row style={styles.switchRow}>
            <View style={{ flex: 1 }}>
              <Text style={type.bodyStrong}>{t("C'est une promotion")}</Text>
              <Text style={type.tiny}>{t("Fidélité, lot, 2+1, date courte…")}</Text>
            </View>
            <Switch value={promo} onValueChange={setPromo} trackColor={{ true: colors.navy }} />
          </Row>
          {promo && (
            <View style={{ gap: space.md }}>
              <View style={styles.chips}>
                {PROMO_TYPES.map((p) => (
                  <Chip
                    key={p.value}
                    label={t(p.label)}
                    selected={promoType === p.value}
                    onPress={() => setPromoType(p.value as PromotionType)}
                  />
                ))}
              </View>
              <TextInput
                value={regular}
                onChangeText={setRegular}
                placeholder={clearance ? t("Prix normal, barré sur l'étiquette (facultatif)") : t("Prix sans la promo (facultatif)")}
                placeholderTextColor={colors.muted}
                keyboardType={digits === 0 ? "number-pad" : "decimal-pad"}
                style={styles.input}
                accessibilityLabel={t("Prix sans la promo")}
              />
              {regularTooLow ? (
                <Text style={[type.tiny, { color: colors.bad }]}>{t("Le prix sans la promo doit être plus élevé que le prix affiché.")}</Text>
              ) : discount !== null ? (
                <Text style={[type.small, { color: colors.good, fontFamily: fonts.semibold }]}>
                  {t("Soit −{n} % sur le prix normal.", { n: discount })}
                </Text>
              ) : null}
            </View>
          )}

          <Text style={styles.label}>{t("Photo de l'étiquette")}</Text>
          {clearance && !photo && (
            <Text style={[type.tiny, { marginBottom: space.sm }]}>{t("Une photo de l'étiquette « date courte » aide les autres à y croire.")}</Text>
          )}
          {photo ? (
            <Row style={styles.photoRow}>
              <Image source={{ uri: photo }} style={styles.photo} />
              <View style={{ flex: 1, gap: space.sm }}>
                <Text style={type.small}>{t("Photo prête. Elle rend ton relevé plus fiable.")}</Text>
                <Row>
                  <Button label={t("Reprendre")} variant="secondary" compact onPress={() => setCameraOpen(true)} />
                  <Button label={t("Retirer")} variant="ghost" compact onPress={() => setPhoto(null)} />
                </Row>
              </View>
            </Row>
          ) : (
            <Button
              label={t("Photographier l'étiquette")}
              icon="camera-outline"
              variant="secondary"
              onPress={() => setCameraOpen(true)}
            />
          )}

          {storesFromCache && (
            <Text style={[type.tiny, { marginTop: space.sm }]}>
              {t("Pas de réseau : magasins enregistrés lors de ta dernière connexion. Ton relevé partira dès que possible.")}
            </Text>
          )}
          {!gps && stores && (
            <Text style={[type.tiny, { marginTop: space.sm }]}>
              {t("Position GPS indisponible : ton relevé sera publié, mais sans la vérification « sur place ».")}
            </Text>
          )}
          {error && <View style={{ marginTop: space.md }}><ErrorBox message={error} /></View>}
        </ScrollView>

        <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
          <Button
            label={clearance ? t("Publier le bon plan") : t("Publier le prix")}
            icon="checkmark"
            onPress={publish}
            disabled={!canPublish}
            loading={saving}
          />
        </View>
      </KeyboardAvoidingView>

      <ProofCamera
        visible={cameraOpen}
        onClose={() => setCameraOpen(false)}
        onCapture={(uri) => {
          setPhoto(uri);
          setCameraOpen(false);
        }}
      />
    </AppModal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.bg },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.lg,
    borderBottomWidth: 1,
    borderBottomColor: colors.line,
    backgroundColor: colors.surface,
  },
  body: { padding: space.lg, paddingBottom: space.xxl },
  label: { ...type.bodyStrong, marginTop: space.xl, marginBottom: space.sm },
  storeList: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  storeRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  storeRowSelected: { backgroundColor: colors.navySoft },
  hereBadge: { backgroundColor: colors.goodSoft, borderRadius: 4, paddingHorizontal: 6, paddingVertical: 2 },
  hereText: { fontFamily: fonts.semibold, fontSize: 12, color: colors.good },
  priceBox: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    paddingHorizontal: space.lg,
    borderWidth: 1,
    borderColor: colors.line,
  },
  priceInput: { flex: 1, minWidth: 0, fontFamily: fonts.displayHeavy, fontSize: 60, color: colors.ink, paddingVertical: space.sm },
  euro: { fontFamily: fonts.display, fontSize: 34, color: colors.ink, marginLeft: space.sm },
  switchRow: { marginTop: space.lg, backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
  input: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: space.md,
    paddingVertical: space.md,
    fontFamily: fonts.medium,
    fontSize: 16,
    color: colors.ink,
  },
  photoRow: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.md, gap: space.md },
  photo: { width: 72, height: 96, borderRadius: radius.sm, backgroundColor: colors.surfaceAlt },
  footer: { padding: space.lg, paddingTop: space.md, backgroundColor: colors.bg, borderTopWidth: 1, borderTopColor: colors.line },
});
