import React from "react";
import { Image, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { imageUrl } from "../api";
import { space } from "../theme";
import { IconButton } from "../ui";
import { AppModal } from "./AppModal";
import { t } from "../i18n";

/** Photo en grand, sur fond noir (étiquette d'un bon plan : on vérifie soi-même). */
export function PhotoViewer({ uri, label, onClose }: { uri: string | null; label: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <AppModal visible={!!uri} onClose={onClose} fullScreen dark>
      <View style={styles.screen}>
        {uri ? <Image source={{ uri: imageUrl(uri) }} style={styles.photo} resizeMode="contain" accessibilityLabel={label} /> : null}
        <View style={[styles.close, { top: insets.top + space.sm }]}>
          <IconButton icon="close" label={t("Fermer la photo")} tone="glass" onPress={onClose} />
        </View>
      </View>
    </AppModal>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#000" },
  photo: { flex: 1 },
  close: { position: "absolute", left: space.lg },
});
