import Ionicons from "@expo/vector-icons/Ionicons";
import React, { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";

import { colors, fonts, radius, space, type } from "../theme";
import { IconButton } from "../ui";
import { downscalePhoto } from "../webPhoto";
import { AppModal } from "./AppModal";
import type { ProofCamera as NativeProofCamera } from "./ProofCamera";
import { PHOTO_MODES, type PhotoMode } from "./photoModes";
import { t } from "../i18n";

/**
 * Photo, version navigateur : l'appareil photo du téléphone lui-même, en pleine résolution,
 * avec la mise au point et le flash (une capture du flux vidéo serait floue et petite).
 *
 * Le bouton est un vrai champ « fichier » : c'est le geste de l'utilisateur qui ouvre
 * l'appareil photo, comme l'exige Safari. Étiquette de prix : l'appareil photo directement
 * (la photo prouve le prix du jour). Ticket et produit : on peut aussi choisir une photo
 * déjà prise.
 */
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
  const m = PHOTO_MODES[mode];
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setProblem(null);
      setPreparing(false);
    }
  }, [visible]);

  async function onFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // reprendre la même photo doit redéclencher l'événement
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setProblem(t("Ce fichier n'est pas une photo."));
      return;
    }
    setPreparing(true);
    setProblem(null);
    try {
      onCapture(await downscalePhoto(file, m.maxSide, m.compress));
    } catch {
      setProblem(t("Cette photo n'a pas pu être lue. Reprends-la, ou choisis-en une autre."));
    } finally {
      setPreparing(false);
    }
  }

  return (
    <AppModal visible={visible} onClose={onClose}>
      <View style={styles.screen}>
        <View style={styles.head}>
          <IconButton icon="close" label={t("Annuler")} onPress={onClose} />
        </View>
        <View style={styles.body}>
          <View style={styles.icon}>
            <Ionicons name={mode === "receipt" ? "receipt-outline" : mode === "product" ? "cube-outline" : "pricetag-outline"} size={34} color={colors.ink} />
          </View>
          <Text style={styles.title}>{t(m.title)}</Text>
          <Text style={[type.body, styles.center]}>{t(m.hint)}</Text>
          <Text style={[type.small, styles.center]}>{t(m.permission)}</Text>

          <View style={styles.buttonWrap}>
            <View style={styles.button} pointerEvents="none">
              {preparing ? (
                <ActivityIndicator color={colors.white} />
              ) : (
                <>
                  <Ionicons name="camera" size={22} color={colors.white} />
                  <Text style={styles.buttonText}>{t("Prendre la photo")}</Text>
                </>
              )}
            </View>
            {/* Champ fichier transparent posé sur le bouton : le toucher ouvre l'appareil photo */}
            <input
              type="file"
              accept="image/*"
              {...(mode === "price" ? { capture: "environment" } : {})}
              onChange={onFile}
              disabled={preparing}
              aria-label={t("Prendre la photo")}
              style={inputStyle}
            />
          </View>
          {mode !== "price" && <Text style={[type.tiny, styles.center]}>{t("Tu peux aussi choisir une photo déjà prise.")}</Text>}
          {problem && <Text style={[type.small, styles.center, { color: colors.bad }]}>{problem}</Text>}
        </View>
      </View>
    </AppModal>
  );
}

// Même interface que la version téléphone (vérifié à la compilation).
const _sameApi: typeof NativeProofCamera = ProofCamera;
void _sameApi;

const inputStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  opacity: 0,
  cursor: "pointer",
};

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  head: { flexDirection: "row", padding: space.lg },
  body: { flex: 1, justifyContent: "center", paddingHorizontal: space.xl, paddingBottom: space.xxl, gap: space.md },
  icon: {
    alignSelf: "center",
    width: 76,
    height: 76,
    borderRadius: 38,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: space.sm,
  },
  title: { fontFamily: fonts.display, fontSize: 30, color: colors.ink, textAlign: "center" },
  center: { textAlign: "center" },
  buttonWrap: { position: "relative", marginTop: space.lg },
  button: {
    minHeight: 58,
    borderRadius: radius.md,
    backgroundColor: colors.navy,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
  },
  buttonText: { fontFamily: fonts.semibold, fontSize: 18, color: colors.white },
});
