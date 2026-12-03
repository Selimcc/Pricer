import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";

import { api } from "../api";
import { DealCard, useDealVotes } from "../components/DealCard";
import { PhotoViewer } from "../components/PhotoViewer";
import { t } from "../i18n";
import { useApp } from "../state";
import { colors, space, type } from "../theme";
import type { Deal } from "../types";
import { Button, Chip, EmptyState, ErrorBox, Header, IconButton, Loading, Row } from "../ui";

const RADII = [1, 3, 5, 10];

/** Anti-gaspi : tous les produits à date courte encore là autour de toi. */
export function DealsScreen() {
  const { pop, push, coords, userId, around } = useApp();
  const [radiusKm, setRadiusKm] = useState(5);
  const [deals, setDeals] = useState<Deal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const { vote, voting } = useDealVotes(setDeals);

  const load = useCallback(async () => {
    setError(null);
    try {
      setDeals(await api.deals(coords, { radiusKm, userId, limit: 60 }));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("Les bons plans n'ont pas pu être chargés."));
    }
  }, [coords, radiusKm, userId]);

  useEffect(() => {
    setDeals(null);
    load();
  }, [load]);

  const report = () => push({ name: "scanner", mode: "deal" });

  return (
    <View style={styles.screen}>
      <Header
        title={t("Anti-gaspi")}
        subtitle={t("Produits à date courte {around}", { around })}
        onBack={pop}
        right={<IconButton icon="refresh" label={t("Actualiser")} onPress={load} />}
      />
      <ScrollView contentContainerStyle={styles.body}>
        <Text style={type.small}>
          {t("Des produits proches de leur date, vendus moins cher. Il y en a peu et ils partent vite : dis aux suivants s'il en reste.")}
        </Text>
        <Row style={styles.radii}>
          {RADII.map((r) => (
            <Chip key={r} label={`${r} km`} selected={r === radiusKm} onPress={() => setRadiusKm(r)} /> // i18n-ignore
          ))}
        </Row>
        <Button label={t("Signaler une date courte")} icon="add" onPress={report} />

        {error ? (
          <ErrorBox message={error} onRetry={load} />
        ) : !deals ? (
          <Loading text={t("Recherche des bons plans…")} />
        ) : deals.length === 0 ? (
          <EmptyState
            icon="leaf-outline"
            title={t("Rien de signalé pour l'instant")}
            text={t("Aucun produit à date courte {around} ces dernières 48 h, à {km} km. Tu en vois un en magasin ? Partage-le.", { around, km: radiusKm })}
          />
        ) : (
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
            <Text style={[type.tiny, { textAlign: "center" }]}>
              {t("Un bon plan reste affiché 48 h après le dernier « toujours là », et disparaît dès que quelqu'un dit « plus là ».")}
            </Text>
          </View>
        )}
      </ScrollView>
      <PhotoViewer uri={photo} label={t("Photo de l'étiquette")} onClose={() => setPhoto(null)} />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  body: { paddingHorizontal: space.lg, paddingBottom: space.xxl, gap: space.md },
  radii: { flexWrap: "wrap" },
});
