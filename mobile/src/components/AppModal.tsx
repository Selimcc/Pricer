import React, { useEffect, useRef } from "react";
import { Modal, StyleSheet, useWindowDimensions, View } from "react-native";

import { openModalEntry } from "../history";
import { isWeb } from "../platform";
import { colors } from "../theme";

/**
 * Fenêtre de l'app (feuille ou plein écran), à utiliser à la place de <Modal>.
 *
 * - Version web : « retour » (bouton du navigateur, geste Android) la ferme au lieu de
 *   quitter l'écran ; sur un grand écran, elle s'affiche dans la colonne de l'app au lieu
 *   d'occuper toute la largeur.
 * - Téléphone : une Modal normale (onRequestClose gère le bouton retour d'Android).
 */
export function AppModal({
  visible,
  onClose,
  fullScreen,
  dark,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  /** Appareil photo, scanner : tout l'écran (sinon feuille) */
  fullScreen?: boolean;
  /** Fond noir derrière le contenu (appareil photo) */
  dark?: boolean;
  children: React.ReactNode;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // Grand écran : la fenêtre apparaît en fondu (un fond assombri qui glisse ferait bizarre).
  const wide = useWindowDimensions().width > COLUMN_WIDTH + 40;

  useEffect(() => {
    if (!visible) return;
    return openModalEntry(() => closeRef.current());
  }, [visible]);

  if (!isWeb) {
    return (
      <Modal
        visible={visible}
        animationType="slide"
        presentationStyle={fullScreen ? "fullScreen" : "pageSheet"}
        onRequestClose={onClose}
      >
        {children}
      </Modal>
    );
  }

  return (
    <Modal visible={visible} animationType={wide ? "fade" : "slide"} transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={[styles.column, dark && { backgroundColor: "#000" }]}>{children}</View>
      </View>
    </Modal>
  );
}

const COLUMN_WIDTH = 480;

const styles = StyleSheet.create({
  // Sur téléphone, la colonne prend toute la largeur : le fond ne se voit pas.
  backdrop: { flex: 1, alignItems: "center", backgroundColor: "rgba(20,33,61,0.45)" },
  column: { flex: 1, width: "100%", maxWidth: COLUMN_WIDTH, backgroundColor: colors.bg, overflow: "hidden" },
});
