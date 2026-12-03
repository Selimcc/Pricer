import React, { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";

import { api } from "../api";
import { DealCard, useDealVotes } from "../components/DealCard";
import { PhotoViewer } from "../components/PhotoViewer";
import { distance, promotionName } from "../format";
import { t } from "../i18n";
import { freshnessLabel } from "../labels";
import { openDirections } from "../maps";
import { useApp } from "../state";
import { colors, radius, space, type } from "../theme";
import type { Deal, StoreDetail } from "../types";
import { Button, Confidence, EmptyState, ErrorBox, Header, Loading, PriceTag, ProductThumb, PromoSticker, Row, SectionTitle } from "../ui";

export function StoreScreen({ id }: { id: number }) {
  const { pop, push, coords, userId } = useApp();
  const [data, setData] = useState<StoreDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deals, setDeals] = useState<Deal[] | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const { vote, voting } = useDealVotes(setDeals);

  const load = useCallback(async () => {
    setError(null);
    api.deals(coords, { storeId: id, userId }).then(setDeals).catch(() => setDeals(null));
    try {
      setData(await api.store(id, coords));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Magasin indisponible."));
    }
  }, [id, coords, userId]);

  useEffect(() => {
    load();
  }, [load]);

  const store = data?.store;
  return (
    <View style={styles.screen}>
      <Header title={store?.chain ?? t("Magasin")} subtitle={store ? distance(store.distance_km) : undefined} onBack={pop} />
      <ScrollView contentContainerStyle={styles.body}>
        {error && <ErrorBox message={error} onRetry={load} />}
        {!data && !error && <Loading />}
        {store && (
          <>
            <View style={styles.card}>
              <Text style={type.bodyStrong}>{store.name}</Text>
              <Text style={type.small}>
                {[store.address, [store.postcode, store.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") ||
                  t("Adresse non renseignée sur OpenStreetMap")}
              </Text>
              <Button
                label={t("Itinéraire")}
                icon="navigate"
                compact
                style={{ alignSelf: "flex-start", marginTop: space.sm }}
                onPress={() => openDirections(store.latitude, store.longitude, store.name)}
              />
            </View>

            {deals && deals.length > 0 && (
              <>
                <SectionTitle>{t("Anti-gaspi ici")}</SectionTitle>
                <View style={{ gap: space.md }}>
                  {deals.map((deal) => (
                    <DealCard
                      key={deal.id}
                      deal={deal}
                      voting={voting === deal.id}
                      onVote={(value) => vote(deal, value)}
                      onOpenProduct={() => push({ name: "product", ean: deal.ean })}
                      onOpenPhoto={setPhoto}
                    />
                  ))}
                </View>
              </>
            )}

            <SectionTitle>{t("Derniers prix relevés")}</SectionTitle>
            {data.prices.length === 0 ? (
              <EmptyState
                icon="pricetags-outline"
                title={t("Pas encore de prix ici")}
                text={t("Tu passes dans ce magasin ? Scanne un produit et relève son prix : tu seras le premier.")}
                action={<Button label={t("Scanner un produit")} icon="scan" onPress={() => push({ name: "scanner", mode: "lookup" })} />}
              />
            ) : (
              <View style={styles.list}>
                {data.prices.map((p) => (
                  <Pressable key={p.observation_id} style={styles.row} onPress={() => push({ name: "product", ean: p.product.ean })}>
                    <ProductThumb uri={p.product.image_url} size={44} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={type.bodyStrong} numberOfLines={1}>{p.product.name}</Text>
                      <Row style={{ gap: space.sm }}>
                        <Text style={type.tiny}>{freshnessLabel(p.observed_at)}</Text>
                        <Confidence level={p.confidence_level} showLabel={false} />
                        {p.is_promotion && <PromoSticker label={promotionName(p.promotion_type, p.promotion_label)} small />}
                      </Row>
                    </View>
                    <PriceTag value={p.price} currency={p.currency} size="md" />
                  </Pressable>
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>
      <PhotoViewer uri={photo} label={t("Photo de l'étiquette")} onClose={() => setPhoto(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: space.lg, paddingBottom: space.xxl },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: 2 },
  list: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
