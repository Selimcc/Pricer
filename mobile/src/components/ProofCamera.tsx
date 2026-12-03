import { CameraView, useCameraPermissions } from "expo-camera";
import React, { useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { shrinkPhoto } from "../photo";
import { colors, fonts, space, type } from "../theme";
import { Button, EmptyState, IconButton } from "../ui";
import { AppModal } from "./AppModal";
import { PHOTO_MODES as MODES, type PhotoMode } from "./photoModes";
import { t } from "../i18n";

/** Appareil photo plein écran : étiquette de prix ou emballage du produit. */
export function ProofCamera({
  visible,
  onClose,
  onCapture,
  mode = "price",
}: {
  visible: boolean;
  onClose: () => void;
  onCapture: (uri: string) => void;
  mode?: PhotoMode;
}) {
  const m = MODES[mode];
  const [permission, requestPermission] = useCameraPermissions();
  const [taking, setTaking] = useState(false);
  const camera = useRef<CameraView>(null);
  const insets = useSafeAreaInsets();

  async function take() {
    if (!camera.current || taking) return;
    setTaking(true);
    try {
      const photo = await camera.current.takePictureAsync({ quality: 0.9 });
      if (photo?.uri) onCapture(await shrinkPhoto(photo.uri, photo.width, photo.height, m.maxSide, m.compress));
    } finally {
      setTaking(false);
    }
  }

  return (
    <AppModal visible={visible} onClose={onClose} fullScreen dark>
      {!permission?.granted ? (
        <View style={[styles.permission, { paddingTop: insets.top + space.lg }]}>
          <View style={{ alignSelf: "flex-start" }}>
            <IconButton icon="close" label={t("Fermer")} onPress={onClose} />
          </View>
          <EmptyState
            icon="camera-outline"
            title={t(m.title)}
            text={t(m.permission)}
            action={<Button label={t("Autoriser la caméra")} icon="camera" onPress={requestPermission} />}
          />
        </View>
      ) : (
        <View style={styles.dark}>
          <CameraView ref={camera} style={StyleSheet.absoluteFill} facing="back" />
          <View style={[styles.top, { paddingTop: insets.top + space.sm }]}>
            <IconButton icon="close" label={t("Annuler")} tone="glass" onPress={onClose} />
            <Text style={styles.title}>{t(m.title)}</Text>
            <View style={{ width: 42 }} />
          </View>
          <View style={[styles.bottom, { paddingBottom: insets.bottom + space.lg }]}>
            <Text style={styles.hint}>{t(m.hint)}</Text>
            <Button label={t("Prendre la photo")} icon="camera" onPress={take} loading={taking} />
          </View>
        </View>
      )}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  dark: { flex: 1, backgroundColor: "#000" },
  permission: { flex: 1, backgroundColor: colors.bg, padding: space.lg },
  top: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: space.lg,
  },
  title: { fontFamily: fonts.display, fontSize: 22, color: colors.white },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, padding: space.lg, gap: space.md },
  hint: { ...type.bodyStrong, color: colors.white, textAlign: "center", textShadowColor: "#000", textShadowRadius: 6 },
});
