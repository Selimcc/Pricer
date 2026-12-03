import Ionicons from "@expo/vector-icons/Ionicons";
import * as Haptics from "expo-haptics";
import React, { useCallback, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";

import { api, imageUrl } from "../api";
import { distance, sinceLabel } from "../format";
import { t, tn } from "../i18n";
import { contributorLabel, percentOff, sourceName } from "../labels";
import { openDirections } from "../maps";
import { useApp } from "../state";
import { colors, fonts, radius, space, type } from "../theme";
import type { ContributorBadge, Deal } from "../types";
import { Button, Meta, PriceTag, ProductThumb, PromoSticker, Row } from "../ui";

/*
 * Bons plans anti-gaspi : produits à date courte vendus moins cher, relevés par la communauté.
 * Ils partent vite. Chaque carte montre ce qui permet d'y croire (photo de l'étiquette, relevé
 * fait sur place, confirmations, fiabilité de la personne qui l'a posté) et demande aux suivants
 * s'il en reste.
 */

type IconName = React.ComponentProps<typeof Ionicons>["name"];

const BADGES: Record<ContributorBadge["level"], { icon: IconName; color: string }> = {
  trusted: { icon: "shield-checkmark", color: colors.good },
  regular: { icon: "person-outline", color: colors.muted },
  new: { icon: "person-add-outline", color: colors.muted },
  doubtful: { icon: "alert-circle-outline", color: colors.bad },
};

/** Fiabilité de la personne qui a posté (ou la source, pour les données ouvertes). */
export function ContributorMeta({ badge, fallback }: { badge: ContributorBadge | null; fallback?: string }) {
  if (!badge) return fallback ? <Meta icon="globe-outline" text={fallback} /> : null;
  const b = BADGES[badge.level];
  return <Meta icon={b.icon} color={b.color} text={contributorLabel(badge)} />;
}

export const dealSticker = (deal: Deal) => (deal.discount_percent ? percentOff(deal.discount_percent) : t("Date courte"));

/** Votes « toujours là / plus là » d'une liste de bons plans, avec leurs messages. */
export function useDealVotes(setDeals: React.Dispatch<React.SetStateAction<Deal[] | null>>) {
  const { userId, showToast } = useApp();
  const [voting, setVoting] = useState<number | null>(null);

  const vote = useCallback(
    async (deal: Deal, value: 1 | -1) => {
      if (voting !== null) return;
      setVoting(deal.id);
      try {
        await api.vote(deal.id, userId, value);
        Haptics.selectionAsync().catch(() => {});
        if (value === -1) {
          setDeals((list) => list?.filter((d) => d.id !== deal.id) ?? list);
          showToast(deal.is_mine ? t("C'est noté, ton bon plan est retiré.") : t("Merci ! Il est retiré pour tout le monde."), "success");
        } else {
          setDeals(
            (list) =>
              list?.map((d) =>
                d.id === deal.id
                  ? { ...d, my_vote: 1, confirmations: d.confirmations + (d.my_vote === 1 ? 0 : 1), last_confirmed_at: new Date().toISOString() }
                  : d,
              ) ?? list,
          );
          showToast(t("Merci ! C'est confirmé pour les suivants."), "success");
        }
      } catch (e) {
        showToast(e instanceof Error ? e.message : t("Ton avis n'a pas pu être envoyé."), "error");
      } finally {
        setVoting(null);
      }
    },
    [userId, showToast, setDeals, voting],
  );

  return { vote, voting };
}

/** Bon plan en entier : prix, magasin, preuves, et la question « il en reste ? ». */
export function DealCard({
  deal,
  onVote,
  onOpenProduct,
  onOpenPhoto,
  voting,
}: {
  deal: Deal;
  onVote: (value: 1 | -1) => void;
  onOpenProduct: () => void;
  onOpenPhoto: (uri: string) => void;
  voting?: boolean;
}) {
  const photo = deal.proof_image_url;
  return (
    <View style={styles.card}>
      <View style={styles.top}>
        {photo ? (
          <Pressable onPress={() => onOpenPhoto(photo)} accessibilityRole="button" accessibilityLabel={t("Voir la photo de l'étiquette")}>
            <Image source={{ uri: imageUrl(photo) }} style={styles.photo} resizeMode="cover" />
            <View style={styles.photoBadge}>
              <Ionicons name="expand" size={12} color={colors.white} />
            </View>
          </Pressable>
        ) : (
          <Pressable onPress={onOpenProduct} accessibilityRole="button" accessibilityLabel={t("Voir {product}", { product: deal.product })}>
            <ProductThumb uri={deal.image_url} size={76} />
          </Pressable>
        )}
        <Pressable onPress={onOpenProduct} style={{ flex: 1, gap: 4 }} accessibilityRole="button">
          <Row style={{ gap: 6 }}>
            <PromoSticker label={dealSticker(deal)} small />
            <Text style={type.tiny}>{sinceLabel(deal.last_confirmed_at)}</Text>
          </Row>
          <Text style={type.bodyStrong} numberOfLines={2}>
            {deal.product}
          </Text>
          {(deal.brand || deal.quantity) && (
            <Text style={type.tiny} numberOfLines={1}>
              {[deal.brand, deal.quantity].filter(Boolean).join(" · ")}
            </Text>
          )}
        </Pressable>
        <View style={styles.prices}>
          <PriceTag value={deal.price} currency={deal.currency} size="md" />
          {deal.regular_price ? <PriceTag value={deal.regular_price} currency={deal.currency} size="sm" tone="muted" struck /> : null}
        </View>
      </View>

      <Pressable
        onPress={() => openDirections(deal.store_latitude, deal.store_longitude, deal.store_name)}
        style={styles.store}
        accessibilityRole="button"
        accessibilityLabel={t("Itinéraire vers {store}", { store: deal.store_name })}
      >
        <Ionicons name="storefront-outline" size={16} color={colors.ink} />
        <Text style={[type.small, { flex: 1, color: colors.ink }]} numberOfLines={1}>
          {deal.chain}
          {deal.distance_km != null ? ` · ${distance(deal.distance_km)}` : ""}
        </Text>
        <Text style={styles.go}>{t("Y aller")}</Text>
        <Ionicons name="navigate" size={15} color={colors.ink} />
      </Pressable>

      <View style={styles.trust}>
        {deal.has_proof && <Meta icon="camera-outline" color={colors.good} text={t("Photo de l'étiquette")} />}
        {deal.gps_verified && <Meta icon="location" color={colors.good} text={t("Relevé sur place")} />}
        {deal.confirmations > 0 && (
          <Meta
            icon="people-outline"
            color={colors.good}
            text={tn(deal.confirmations, "Confirmé par {n} personne", "Confirmé par {n} personnes")}
          />
        )}
        <ContributorMeta badge={deal.contributor} fallback={sourceName(deal.source, deal.source_label)} />
      </View>

      {deal.is_mine ? (
        <Row style={styles.actions}>
          <Text style={[type.small, { flex: 1 }]}>{t("C'est ton bon plan. Il n'y en a plus ?")}</Text>
          <Button label={t("Plus là")} icon="close" variant="secondary" compact loading={voting} onPress={() => onVote(-1)} />
        </Row>
      ) : (
        <View style={styles.actions}>
          <Text style={type.bodyStrong}>{deal.my_vote === 1 ? t("Merci, tu l'as confirmé.") : t("Il en reste en rayon ?")}</Text>
          <Row>
            <Button
              label={deal.my_vote === 1 ? t("Confirmé") : t("Toujours là")}
              icon={deal.my_vote === 1 ? "checkmark-circle" : "checkmark"}
              variant={deal.my_vote === 1 ? "good" : "secondary"}
              compact
              disabled={voting}
              onPress={() => onVote(1)}
              style={{ flex: 1 }}
            />
            <Button label={t("Plus là")} icon="close" variant="secondary" compact disabled={voting} onPress={() => onVote(-1)} style={{ flex: 1 }} />
          </Row>
        </View>
      )}
    </View>
  );
}

/** Version courte (accueil, fiche produit) : on touche pour voir la liste complète. */
export function DealRow({ deal, onPress }: { deal: Deal; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={styles.row} accessibilityRole="button">
      <ProductThumb uri={deal.image_url} size={44} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={type.bodyStrong} numberOfLines={1}>
          {deal.product}
        </Text>
        <Text style={type.tiny} numberOfLines={1}>
          {deal.chain}
          {deal.distance_km != null ? ` · ${distance(deal.distance_km)}` : ""} · {sinceLabel(deal.last_confirmed_at)}
        </Text>
      </View>
      <View style={{ alignItems: "flex-end", gap: 3 }}>
        <PromoSticker label={dealSticker(deal)} small />
        <PriceTag value={deal.price} currency={deal.currency} size="sm" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, overflow: "hidden" },
  top: { flexDirection: "row", gap: space.md, padding: space.md, alignItems: "flex-start" },
  photo: { width: 76, height: 76, borderRadius: radius.sm, backgroundColor: colors.surfaceAlt },
  photoBadge: {
    position: "absolute",
    right: 4,
    bottom: 4,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: "rgba(10,18,36,0.6)",
    alignItems: "center",
    justifyContent: "center",
  },
  prices: { alignItems: "flex-end", gap: 2 },
  store: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    marginHorizontal: space.md,
    paddingHorizontal: space.md,
    paddingVertical: space.sm,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceAlt,
  },
  go: { fontFamily: fonts.semibold, fontSize: 14, color: colors.ink },
  trust: { flexDirection: "row", flexWrap: "wrap", gap: space.md, paddingHorizontal: space.md, paddingTop: space.md },
  actions: { gap: space.sm, padding: space.md, marginTop: space.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    padding: space.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
});
