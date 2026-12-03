import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ApiError, api, imageUrl } from "../api";
import { ContributeSheet } from "../components/ContributeSheet";
import { DealRow } from "../components/DealCard";
import { PriceHistoryChart } from "../components/PriceHistoryChart";
import { ProofCamera } from "../components/ProofCamera";
import { SEARCH_RADIUS_KM } from "../config";
import { distance, money, perUnit, promotionName, signedMoney } from "../format";
import { t, tn } from "../i18n";
import { familyName, freshnessLabel, sourceName } from "../labels";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { Comparison, Deal, PriceHistory, PriceRow, Product } from "../types";
import {
  Button,
  Confidence,
  EmptyState,
  ErrorBox,
  IconButton,
  Loading,
  Meta,
  Nutriscore,
  PriceTag,
  ProductThumb,
  PromoSticker,
  Row,
  SectionTitle,
} from "../ui";

export function ProductScreen({ ean, intent }: { ean: string; intent?: "deal" }) {
  const { pop, replace, push, coords, userId, rememberProduct, showToast, bumpList, locationMode, placeLabel, around } = useApp();
  const insets = useSafeAreaInsets();
  const [product, setProduct] = useState<Product | null>(null);
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loadingPrices, setLoadingPrices] = useState(false);
  const [contributeOpen, setContributeOpen] = useState(false);
  const [preferredStore, setPreferredStore] = useState<number | undefined>();
  const [expanded, setExpanded] = useState<number | null>(null);
  const [proofFor, setProofFor] = useState<number | null>(null);
  const [addingToList, setAddingToList] = useState(false);
  const [productPhotoOpen, setProductPhotoOpen] = useState(false);
  const [history, setHistory] = useState<PriceHistory | null>(null);
  const [deals, setDeals] = useState<Deal[]>([]);
  // Arrivé pour signaler une date courte : la feuille de relevé s'ouvre toute seule, une fois.
  const [dealMode, setDealMode] = useState(intent === "deal");
  const openedForDeal = useRef(false);

  const loadPrices = useCallback(async () => {
    setLoadingPrices(true);
    // Produit à date courte en ce moment autour de toi : on le dit sur la fiche.
    api.deals(coords, { ean, radiusKm: SEARCH_RADIUS_KM, userId, limit: 3 }).then(setDeals).catch(() => setDeals([]));
    try {
      const c = await api.comparison(ean, coords, userId);
      setComparison(c);
      // L'historique profite des prix importés par la comparaison (Open Prices…), dans la même monnaie
      api.history(ean, 90, c.currency).then(setHistory).catch(() => setHistory(null));
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError("unknown", t("Les prix n'ont pas pu être chargés.")));
    } finally {
      setLoadingPrices(false);
    }
  }, [ean, coords, userId]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    (async () => {
      try {
        const p = await api.product(ean);
        if (cancelled) return;
        setProduct(p);
        rememberProduct(p);
        await loadPrices();
      } catch (e) {
        if (!cancelled) setError(e instanceof ApiError ? e : new ApiError("unknown", t("Erreur inattendue.")));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ean]);

  useEffect(() => {
    if (product && dealMode && !openedForDeal.current) {
      openedForDeal.current = true;
      setPreferredStore(undefined);
      setContributeOpen(true);
    }
  }, [product, dealMode]);

  // La position GPS arrive parfois après l'ouverture : on recharge les prix.
  useEffect(() => {
    if (product) loadPrices();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coords.latitude, coords.longitude]);

  async function addToList() {
    setAddingToList(true);
    try {
      await api.addToList(userId, ean);
      bumpList();
      Haptics.selectionAsync().catch(() => {});
      showToast(t("Ajouté à ta liste de courses"), "success");
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("Impossible d'ajouter à la liste."), "error");
    } finally {
      setAddingToList(false);
    }
  }

  async function vote(row: PriceRow, value: 1 | -1) {
    try {
      const r = await api.vote(row.observation_id, userId, value);
      Haptics.selectionAsync().catch(() => {});
      showToast(value === 1 ? t("Merci, prix confirmé.") : t("Merci, c'est noté. Tu peux relever le nouveau prix."), "success");
      if (r.disputed) return loadPrices();
      setComparison((c) =>
        c && {
          ...c,
          results: c.results.map((x) =>
            x.observation_id === row.observation_id
              ? { ...x, confirmations: r.confirmations, rejections: r.rejections, my_vote: r.my_vote,
                  confidence: r.confidence, confidence_level: r.confidence_level }
              : x,
          ),
        },
      );
      if (value === -1) {
        setPreferredStore(row.store_id);
        setContributeOpen(true);
      }
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("Ton vote n'a pas pu être envoyé."), "error");
    }
  }

  async function uploadProof(uri: string) {
    const id = proofFor;
    setProofFor(null);
    if (!id) return;
    try {
      await api.uploadProof(id, userId, uri);
      showToast(t("Photo ajoutée à ton relevé."), "success");
      loadPrices();
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("La photo n'a pas pu être envoyée."), "error");
    }
  }

  async function uploadProductPhoto(uri: string) {
    setProductPhotoOpen(false);
    try {
      const updated = await api.uploadProductImage(ean, userId, uri);
      setProduct(updated);
      rememberProduct(updated);
      showToast(t("Merci ! La fiche du produit est complétée."), "success");
    } catch (e) {
      showToast(e instanceof Error ? e.message : t("La photo n'a pas pu être envoyée."), "error");
    }
  }

  // --- États sans produit -------------------------------------------------
  if (error && !product) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top + space.sm }]}>
        <View style={styles.topBar}>
          <IconButton icon="chevron-back" label={t("Retour")} onPress={pop} />
        </View>
        {error.code === "product_not_found" ? (
          <EmptyState
            icon="help-circle-outline"
            title={t("Produit pas encore référencé")}
            text={t("Le code {ean} n'est ni dans notre base ni dans Open Food Facts. Ajoute-le en 20 secondes, il servira à tout le monde.", { ean })}
            action={<Button label={t("Ajouter ce produit")} icon="add" onPress={() => replace({ name: "createProduct", ean })} />}
          />
        ) : error.code === "invalid_ean" ? (
          <EmptyState
            icon="barcode-outline"
            title={t("Code-barres illisible")}
            text={error.message}
            action={<Button label={t("Rescanner")} icon="scan" onPress={() => replace({ name: "scanner", mode: "lookup" })} />}
          />
        ) : (
          <View style={{ padding: space.lg }}>
            <ErrorBox message={error.message} onRetry={() => replace({ name: "product", ean })} />
          </View>
        )}
      </View>
    );
  }

  if (!product) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top + space.sm }]}>
        <View style={styles.topBar}>
          <IconButton icon="chevron-back" label={t("Retour")} onPress={pop} />
        </View>
        <Loading text={t("Recherche du produit…")} />
      </View>
    );
  }

  const results = comparison?.results ?? [];
  const best = results[0];
  // Une seule monnaie par comparaison : celle de la zone (CHF à Genève, € à Annemasse)
  const currency = comparison?.currency ?? "EUR";
  const family = familyName(product.source, product.family);

  return (
    <View style={styles.screen}>
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + space.sm, paddingBottom: insets.bottom + 110 }}
        refreshControl={<RefreshControl refreshing={loadingPrices && !!comparison} onRefresh={loadPrices} />}
      >
        <View style={styles.topBar}>
          <IconButton icon="chevron-back" label={t("Retour")} onPress={pop} />
          <IconButton icon="scan" label={t("Scanner un autre produit")} onPress={() => replace({ name: "scanner", mode: "lookup" })} />
        </View>

        {/* Produit */}
        <View style={styles.productHead}>
          {product.image_url ? (
            <ProductThumb uri={product.image_url} size={84} />
          ) : (
            <Pressable
              onPress={() => setProductPhotoOpen(true)}
              style={styles.addPhoto}
              accessibilityRole="button"
              accessibilityLabel={t("Ajouter une photo du produit")}
            >
              <Ionicons name="camera-outline" size={22} color={colors.ink} />
              <Text style={styles.addPhotoText}>{t("Ajouter\nune photo")}</Text>
            </Pressable>
          )}
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={styles.productName} numberOfLines={3}>
              {product.name}
            </Text>
            <Text style={type.small} numberOfLines={1}>
              {[product.brand, product.quantity].filter(Boolean).join(" · ") || t("Marque inconnue")}
            </Text>
            <Row style={{ gap: space.sm, marginTop: 2 }}>
              <Nutriscore grade={product.nutriscore_grade} />
              {family && !product.nutriscore_grade ? <Text style={styles.family}>{family}</Text> : null}
              <Text style={type.tiny}>EAN {product.ean}</Text>{/* i18n-ignore */}
            </Row>
          </View>
        </View>

        <View style={styles.pad}>
          {deals.length > 0 && (
            <View style={styles.deals}>
              <Row style={styles.dealsHead}>
                <Ionicons name="leaf-outline" size={18} color={colors.good} />
                <Text style={[type.bodyStrong, { flex: 1 }]}>{t("En date courte {around}", { around })}</Text>
              </Row>
              {deals.map((d) => (
                <DealRow key={d.id} deal={d} onPress={() => push({ name: "deals" })} />
              ))}
            </View>
          )}
          {!comparison && loadingPrices && <Loading text={t("Recherche des prix {around}…", { around })} />}
          {error && comparison === null && !loadingPrices && <ErrorBox message={error.message} onRetry={loadPrices} />}

          {/* Meilleur prix */}
          {best && (
            <View style={styles.best}>
              <Text style={styles.bestLabel}>
                {results.length > 1 ? t("Le moins cher {around}", { around }) : t("Seul prix connu {around}", { around })}
              </Text>
              <Row style={{ alignItems: "flex-start", justifyContent: "space-between" }}>
                <View style={{ gap: space.xs }}>
                  <View style={best.is_promotion ? styles.bestPromoTag : undefined}>
                    <PriceTag value={best.price} currency={currency} size="xl" tone={best.is_promotion ? "promo" : "white"} />
                  </View>
                  {best.regular_price ? (
                    <Text style={styles.bestSub}>{t("au lieu de {price}", { price: money(best.regular_price, currency) })}</Text>
                  ) : null}
                </View>
                {best.is_promotion && <PromoSticker label={promotionName(best.promotion_type, best.promotion_label)} />}
              </Row>
              <Text style={styles.bestStore} numberOfLines={1}>
                {best.chain}
              </Text>
              <Text style={styles.bestSub} numberOfLines={1}>
                {best.store_name !== best.chain ? `${best.store_name} · ` : ""}
                {distance(best.distance_km)} · {t("relevé {when}", { when: freshnessLabel(best.observed_at).toLowerCase() })}
                {best.source === "online" ? ` · ${sourceName(best.source, best.source_label)}` : ""}
              </Text>
              <View style={styles.bestFacts}>
                {best.unit_price ? (
                  <Text style={styles.bestFact}>
                    {perUnit(best.unit_price, best.unit_price_unit, currency, best.unit_price_label)}
                  </Text>
                ) : null}
                {comparison?.deal && (
                  <Text style={[styles.bestFact, { color: "#8EE3BE" }]}>
                    {t("{n} % sous le prix habituel", { n: comparison.deal.percent })}
                  </Text>
                )}
                {comparison && comparison.potential_savings > 0 && (
                  <Text style={styles.bestFact}>
                    {t("Jusqu'à {amount} d'écart entre les magasins", { amount: money(comparison.potential_savings, currency) })}
                  </Text>
                )}
              </View>
            </View>
          )}

          {/* Actions */}
          {comparison && (
            <Row style={{ marginTop: space.md }}>
              <Button label={t("Ma liste")} icon="add" variant="secondary" onPress={addToList} loading={addingToList} style={{ flex: 1 }} />
              <Button
                label={t("Relever un prix")}
                icon="pricetag-outline"
                onPress={() => {
                  setPreferredStore(undefined);
                  setContributeOpen(true);
                }}
                style={{ flex: 1.4 }}
              />
            </Row>
          )}

          {/* Aucun prix proche et récent */}
          {comparison && results.length === 0 && (
            <>
              <EmptyState
                icon="storefront-outline"
                title={t("Pas encore de prix récent à moins de {km} km", { km: SEARCH_RADIUS_KM })}
                text={
                  comparison.area.osm_import === "failed" && comparison.area.stores_in_area === 0
                    ? t("La carte des magasins n'a pas pu être chargée (OpenStreetMap). Réessaie dans un moment.")
                    : t("Personne n'a encore relevé ce produit dans les magasins {around}. Tu es en magasin ? Relève le prix affiché : tu seras le premier.", { around })
                }
              />
              {comparison.fallback && comparison.fallback.results.length > 0 && (
                <>
                  <SectionTitle>{t("Les prix connus les plus proches")}</SectionTitle>
                  <Text style={[type.small, { marginBottom: space.sm }]}>
                    {t("À titre indicatif : ces relevés sont plus loin ou plus anciens, le prix a pu changer.")}
                    {comparison.fallback.price_stats && comparison.fallback.price_stats.count >= 3
                      ? " " + t("Prix habituel : {price} ({n} relevés sur un an).", {
                          price: money(comparison.fallback.price_stats.median, comparison.fallback.currency ?? currency),
                          n: comparison.fallback.price_stats.count,
                        })
                      : ""}
                  </Text>
                  <View style={styles.list}>
                    {comparison.fallback.results.map((row) => (
                      <Pressable key={row.observation_id} style={styles.fallbackRow} onPress={() => push({ name: "store", id: row.store_id })}>
                        <View style={{ flex: 1, gap: 3 }}>
                          <Text style={type.bodyStrong} numberOfLines={1}>{row.chain}</Text>
                          <Text style={type.tiny} numberOfLines={1}>
                            {[row.store_city, distance(row.distance_km), freshnessLabel(row.observed_at).toLowerCase(),
                          row.source === "online" ? sourceName(row.source, row.source_label) : null].filter(Boolean).join(" · ")}
                          </Text>
                        </View>
                        <PriceTag value={row.price} currency={row.currency} size="md" tone="muted" />
                      </Pressable>
                    ))}
                  </View>
                </>
              )}
            </>
          )}

          {/* Tous les prix */}
          {results.length > 0 && (
            <>
              <SectionTitle right={<Text style={type.tiny}>{tn(results.length, "{n} magasin", "{n} magasins")}</Text>}>
                {t("Tous les prix")}
              </SectionTitle>
              <View style={styles.list}>
                {results.map((row, i) => (
                  <PriceLine
                    key={row.observation_id}
                    row={row}
                    currency={currency}
                    first={i === 0}
                    open={expanded === row.observation_id}
                    onToggle={() => setExpanded((x) => (x === row.observation_id ? null : row.observation_id))}
                    onVote={(v) => vote(row, v)}
                    onAddProof={() => setProofFor(row.observation_id)}
                    onOpenStore={() => push({ name: "store", id: row.store_id })}
                  />
                ))}
              </View>
            </>
          )}

          {/* Autres enseignes, plus loin : le magasin le plus proche de chaque enseigne absente autour */}
          {comparison?.other_chains && comparison.other_chains.results.length > 0 && (
            <>
              <SectionTitle right={<Text style={type.tiny}>{t("jusqu'à {km} km", { km: comparison.other_chains.radius_km })}</Text>}>
                {t("Les autres enseignes")}
              </SectionTitle>
              <Text style={[type.small, { marginBottom: space.sm }]}>
                {t("Pas encore de prix près de toi dans ces enseignes : voici leur magasin le plus proche. Le prix peut varier d'un magasin à l'autre.")}
              </Text>
              <View style={styles.list}>
                {comparison.other_chains.results.map((row) => (
                  <Pressable
                    key={row.observation_id}
                    style={styles.fallbackRow}
                    onPress={() => push({ name: "store", id: row.store_id })}
                    accessibilityRole="button"
                    accessibilityLabel={t("{price} chez {store}, à {distance}", {
                      price: money(row.price, currency),
                      store: row.chain,
                      distance: distance(row.distance_km),
                    })}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={type.bodyStrong} numberOfLines={1}>{row.chain}</Text>
                      <Text style={type.tiny} numberOfLines={1}>
                        {[row.store_city, distance(row.distance_km), freshnessLabel(row.observed_at).toLowerCase(),
                          row.source === "online" ? sourceName(row.source, row.source_label) : null].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end", gap: 2 }}>
                      <PriceTag value={row.price} currency={currency} size="md" />
                      {Math.abs(row.savings_vs_best) >= 0.01 && (
                        <Text style={[type.tiny, { color: row.savings_vs_best < 0 ? colors.good : colors.muted }]}>
                          {signedMoney(row.savings_vs_best, currency)}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                ))}
              </View>
            </>
          )}

          {/* Équivalents : mêmes produits sous d'autres marques (marques distributeur) */}
          {comparison?.equivalents && comparison.equivalents.length > 0 && (
            <>
              <SectionTitle right={<Text style={type.tiny} numberOfLines={1}>{comparison.equivalents[0].group}</Text>}>
                {t("Équivalents")}
              </SectionTitle>
              <View style={styles.list}>
                {comparison.equivalents.map((eq) => (
                  <Pressable
                    key={eq.product.ean}
                    style={styles.fallbackRow}
                    onPress={() => push({ name: "product", ean: eq.product.ean })}
                    accessibilityRole="button"
                    accessibilityLabel={t("{product}, {price} chez {store}", { product: eq.product.name, price: money(eq.price, currency), store: eq.chain })}
                  >
                    <ProductThumb uri={imageUrl(eq.product.image_url)} size={40} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={type.bodyStrong} numberOfLines={1}>
                        {[eq.product.brand, eq.product.name].filter(Boolean).join(" · ")}
                      </Text>
                      <Text style={type.tiny} numberOfLines={1}>
                        {[eq.chain, distance(eq.distance_km), sourceName(eq.source, eq.source_label)].filter(Boolean).join(" · ")}
                      </Text>
                    </View>
                    <View style={{ alignItems: "flex-end", gap: 2 }}>
                      <PriceTag value={eq.price} currency={currency} size="md" />
                      {comparison.best_price != null && Math.abs(eq.price - comparison.best_price) >= 0.01 && (
                        <Text style={[type.tiny, { color: eq.price < comparison.best_price ? colors.good : colors.muted }]}>
                          {signedMoney(eq.price - comparison.best_price, currency)}
                        </Text>
                      )}
                    </View>
                  </Pressable>
                ))}
              </View>
            </>
          )}

          {history && history.points.length >= 3 ? (
            <>
              <SectionTitle right={<Text style={type.tiny}>{t("90 derniers jours")}</Text>}>{t("Évolution du prix")}</SectionTitle>
              <View style={styles.chartCard}>
                <PriceHistoryChart points={history.points} median={history.stats?.median} currency={history.currency ?? currency} />
                <Text style={[type.tiny, { marginTop: space.sm }]}>
                  {t("{n} relevés, tous magasins confondus. Touche le graphique pour voir un relevé.", { n: history.points.length })}
                </Text>
              </View>
            </>
          ) : comparison?.price_stats && comparison.price_stats.count >= 3 ? (
            <Text style={[type.small, { marginTop: space.lg }]}>
              {t("Sur {days} jours, ce produit a été vu entre {min} et {max} ({n} relevés).", {
                days: comparison.price_stats.days,
                min: money(comparison.price_stats.min, currency),
                max: money(comparison.price_stats.max, currency),
                n: comparison.price_stats.count,
              })}
            </Text>
          ) : null}

          {locationMode !== "gps" && locationMode !== "pending" && (
            <Text style={[type.tiny, { marginTop: space.lg }]}>
              {locationMode === "manual" && placeLabel
                ? t("Prix autour de {place}, la ville choisie. Change-la depuis l'accueil.", { place: placeLabel })
                : locationMode === "demo"
                  ? t("Prix calculés autour d'une position de démo (Paris centre). Désactivable dans l'onglet Moi.")
                  : t("Position inconnue : prix calculés autour de Paris centre. Choisis ta ville depuis l'accueil.")}
            </Text>
          )}
          <Text style={[type.tiny, { marginTop: space.lg }]}>
            {t("Prix : communauté Pricer et Open Prices. Produits : Open Food Facts. Magasins : © OpenStreetMap. Données ODbL.")}
          </Text>
        </View>
      </ScrollView>

      <ContributeSheet
        product={product}
        visible={contributeOpen}
        preferredStoreId={preferredStore}
        initialPromo={dealMode ? "clearance" : undefined}
        onClose={() => {
          setContributeOpen(false);
          setDealMode(false);
        }}
        onDone={() => {
          setContributeOpen(false);
          setDealMode(false);
          loadPrices();
        }}
      />
      <ProofCamera visible={proofFor !== null} onClose={() => setProofFor(null)} onCapture={uploadProof} />
      <ProofCamera mode="product" visible={productPhotoOpen} onClose={() => setProductPhotoOpen(false)} onCapture={uploadProductPhoto} />
    </View>
  );
}

function PriceLine({
  row,
  currency,
  first,
  open,
  onToggle,
  onVote,
  onAddProof,
  onOpenStore,
}: {
  row: PriceRow;
  currency: string;
  first: boolean;
  open: boolean;
  onToggle: () => void;
  onVote: (v: 1 | -1) => void;
  onAddProof: () => void;
  onOpenStore: () => void;
}) {
  return (
    <View style={styles.line}>
      <Pressable onPress={onToggle} style={styles.lineMain} accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <View style={{ flex: 1, gap: 3 }}>
          <Row style={{ gap: 6 }}>
            <Text style={type.bodyStrong} numberOfLines={1}>
              {row.chain}
            </Text>
            {row.is_promotion && <PromoSticker label={promotionName(row.promotion_type, row.promotion_label)} small />}
          </Row>
          <Row style={{ gap: space.md, flexWrap: "wrap" }}>
            <Meta icon="navigate-outline" text={distance(row.distance_km)} />
            <Meta icon="time-outline" text={freshnessLabel(row.observed_at)} />
            {row.source === "online" ? (
              <Meta icon="globe-outline" text={sourceName(row.source, row.source_label)} />
            ) : (
              <Confidence level={row.confidence_level} />
            )}
          </Row>
        </View>
        <View style={{ alignItems: "flex-end" }}>
          <PriceTag value={row.price} currency={currency} size="md" />
          {first ? (
            <Text style={[type.tiny, { color: colors.good }]}>{t("le moins cher")}</Text>
          ) : (
            <Text style={type.tiny}>{signedMoney(row.savings_vs_best, currency)}</Text>
          )}
        </View>
      </Pressable>

      {open && (
        <View style={styles.lineDetail}>
          <Text style={type.small}>
            {row.store_name}
            {row.store_city ? `, ${row.store_city}` : ""}
          </Text>
          <Row style={{ flexWrap: "wrap", gap: space.md }}>
            <Meta
              icon="person-outline"
              text={row.is_mine ? t("Ton relevé") : t("Source : {source}", { source: sourceName(row.source, row.source_label) })}
            />
            {row.gps_verified && <Meta icon="location" color={colors.good} text={t("Relevé sur place")} />}
            {row.has_proof && <Meta icon="image-outline" color={colors.good} text={t("Photo jointe")} />}
            {row.unit_price ? (
              <Meta icon="scale-outline" text={perUnit(row.unit_price, row.unit_price_unit, currency, row.unit_price_label)} />
            ) : null}
            <Meta
              icon="thumbs-up-outline"
              text={
                tn(row.confirmations, "{n} confirmation", "{n} confirmations") +
                (row.rejections ? " · " + tn(row.rejections, "{n} contestation", "{n} contestations") : "")
              }
            />
          </Row>

          {row.proof_image_url && (
            <Image source={{ uri: imageUrl(row.proof_image_url) }} style={styles.proof} resizeMode="cover" />
          )}

          {row.is_mine ? (
            !row.has_proof && <Button label={t("Ajouter une photo de l'étiquette")} icon="camera-outline" variant="secondary" compact onPress={onAddProof} />
          ) : (
            <>
              <Text style={[type.bodyStrong, { marginTop: space.xs }]}>{t("C'est toujours ce prix en rayon ?")}</Text>
              <Row>
                <Button
                  label={row.my_vote === 1 ? t("Confirmé") : t("Oui, c'est ça")}
                  icon={row.my_vote === 1 ? "checkmark-circle" : "checkmark"}
                  variant={row.my_vote === 1 ? "good" : "secondary"}
                  compact
                  onPress={() => onVote(1)}
                  style={{ flex: 1 }}
                />
                <Button
                  label={row.my_vote === -1 ? t("Signalé") : t("Non, il a changé")}
                  icon="close"
                  variant={row.my_vote === -1 ? "danger" : "secondary"}
                  compact
                  onPress={() => onVote(-1)}
                  style={{ flex: 1 }}
                />
              </Row>
            </>
          )}
          <Pressable onPress={onOpenStore} style={styles.storeLink} accessibilityRole="link">
            <Text style={[type.small, { color: colors.ink, fontFamily: fonts.semibold }]}>{t("Voir le magasin")}</Text>
            <Ionicons name="chevron-forward" size={16} color={colors.ink} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  deals: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden", marginBottom: space.lg, borderWidth: 2, borderColor: colors.goodSoft },
  dealsHead: { paddingHorizontal: space.md, paddingTop: space.md, paddingBottom: space.xs },
  topBar: { flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space.lg, marginBottom: space.md },
  pad: { paddingHorizontal: space.lg },
  productHead: { flexDirection: "row", gap: space.lg, paddingHorizontal: space.lg, marginBottom: space.lg, alignItems: "center" },
  addPhoto: {
    width: 84,
    height: 84,
    borderRadius: radius.sm,
    borderWidth: 2,
    borderStyle: "dashed",
    borderColor: colors.line,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  addPhotoText: { fontFamily: fonts.semibold, fontSize: 11, lineHeight: 13, color: colors.ink, textAlign: "center" },
  family: {
    fontFamily: fonts.semibold,
    fontSize: 11,
    color: colors.inkSoft,
    backgroundColor: colors.navySoft,
    borderRadius: 4,
    paddingHorizontal: 6,
    paddingVertical: 2,
    overflow: "hidden",
  },
  productName: { fontFamily: fonts.display, fontSize: 28, lineHeight: 30, color: colors.ink },

  best: { backgroundColor: colors.navy, borderRadius: radius.lg, padding: space.lg, gap: 2 },
  bestLabel: { fontFamily: fonts.medium, fontSize: 14, color: "#AEB9D3", marginBottom: space.xs },
  bestPromoTag: { backgroundColor: colors.promo, borderRadius: 4, paddingHorizontal: space.sm, alignSelf: "flex-start" },
  bestStore: { fontFamily: fonts.display, fontSize: 24, color: colors.white, marginTop: space.sm },
  bestSub: { fontFamily: fonts.medium, fontSize: 14, color: "#C5CEE0" },
  bestFacts: {
    marginTop: space.md,
    paddingTop: space.md,
    borderTopWidth: 1,
    borderTopColor: "rgba(255,255,255,0.15)",
    gap: 4,
  },
  bestFact: { fontFamily: fonts.semibold, fontSize: 14, color: colors.white },

  list: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  lineMain: { flexDirection: "row", alignItems: "center", gap: space.md, padding: space.lg },
  lineDetail: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.sm, backgroundColor: colors.surface },
  proof: { width: "100%", height: 180, borderRadius: radius.md, backgroundColor: colors.surfaceAlt },
  fallbackRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  chartCard: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg },
  storeLink: { flexDirection: "row", alignItems: "center", gap: 2, alignSelf: "flex-start", paddingVertical: space.xs },
});
