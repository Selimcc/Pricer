import { CameraView } from "expo-camera";
import React, { useEffect } from "react";
import type { StyleProp, ViewStyle } from "react-native";

export type BarcodeCameraProps = {
  /** Code lu (chiffres bruts) ; l'écran vérifie que c'est un code-barres valide */
  onScan: (code: string) => void;
  torch?: boolean;
  /** La lampe est-elle pilotable sur cet appareil ? */
  onTorchAvailable?: (available: boolean) => void;
  style?: StyleProp<ViewStyle>;
};

export const RETAIL_BARCODES = ["ean13", "ean8", "upc_a", "upc_e"] as const;

/** Caméra qui lit les codes-barres des produits. Téléphone : lecture native d'expo-camera. */
export function BarcodeCamera({ onScan, torch = false, onTorchAvailable, style }: BarcodeCameraProps) {
  useEffect(() => {
    onTorchAvailable?.(true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <CameraView
      style={style}
      facing="back"
      enableTorch={torch}
      onBarcodeScanned={({ data }) => onScan(data)}
      barcodeScannerSettings={{ barcodeTypes: [...RETAIL_BARCODES] }}
    />
  );
}
