import { BarcodeDetector as ZXingBarcodeDetector } from "barcode-detector";
import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { colors, radius, space, type } from "../theme";
import { Button } from "../ui";
import { preloadBarcodeReader } from "../webScanner";
import type { BarcodeCameraProps } from "./BarcodeCamera";
import { msg, t } from "../i18n";

/**
 * Caméra qui lit les codes-barres, version navigateur.
 *
 * - Vidéo en haute définition (les petits codes-barres restent lisibles de loin).
 * - On n'analyse que la bande centrale de l'image, là où vise l'utilisateur, environ 6 fois
 *   par seconde : rapide, et sans faire chauffer le téléphone.
 * - API BarcodeDetector du navigateur quand elle existe (Chrome Android), sinon ZXing en
 *   WebAssembly (Safari, iPhone), chargé dès l'ouverture du scanner.
 * - Lampe proposée seulement si l'appareil sait la piloter (pas sur iPhone).
 */
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"] as const;
const SCAN_EVERY_MS = 160;

type Detector = { detect(source: HTMLCanvasElement): Promise<{ rawValue: string }[]> };

function makeDetector(): Detector {
  const Native = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (Native) {
    try {
      return new Native({ formats: [...FORMATS] });
    } catch {
      // formats non gérés par ce navigateur : ZXing
    }
  }
  return new ZXingBarcodeDetector({ formats: [...FORMATS] });
}

const MESSAGES = {
  denied: msg(
    "La caméra est bloquée pour Pricer. Sur iPhone : Réglages → Safari → Appareil photo → Autoriser. Tu peux aussi taper le code à la main.",
  ),
  missing: msg("Aucune caméra disponible sur cet appareil. Tape le code à la main."),
  failed: msg("La caméra n'a pas pu démarrer. Ferme les autres apps qui l'utilisent, puis réessaie."),
};

export function BarcodeCamera({ onScan, torch = false, onTorchAvailable, style }: BarcodeCameraProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const onScanRef = useRef(onScan);
  onScanRef.current = onScan;
  const torchRef = useRef(onTorchAvailable);
  torchRef.current = onTorchAvailable;
  const [problem, setProblem] = useState<keyof typeof MESSAGES | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => preloadBarcodeReader(), []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const detector = makeDetector();

    async function scan() {
      if (stopped) return;
      const video = videoRef.current;
      if (video && context && video.readyState >= 2 && video.videoWidth && !document.hidden) {
        const vw = video.videoWidth;
        const vh = video.videoHeight;
        // Hauteur de l'image réellement visible (vidéo en « object-fit: cover »)…
        const shown = Math.max((video.clientWidth || vw) / vw, (video.clientHeight || vh) / vh);
        const visibleH = Math.min(vh, (video.clientHeight || vh) / shown);
        // …et, dedans, la bande centrale où se trouve le viseur, sur toute la largeur de l'image :
        // un code-barres qui dépasse un peu de l'écran se lit quand même.
        const cropW = vw;
        const cropH = Math.min(visibleH * 0.45, cropW * 0.8);
        canvas.width = Math.round(cropW);
        canvas.height = Math.round(cropH);
        context.drawImage(video, (vw - cropW) / 2, (vh - cropH) / 2, cropW, cropH, 0, 0, canvas.width, canvas.height);
        try {
          const code = (await detector.detect(canvas)).find((b) => b.rawValue)?.rawValue;
          if (code && !stopped) onScanRef.current(code);
        } catch {
          // image illisible : on continue
        }
      }
      timer = setTimeout(scan, SCAN_EVERY_MS);
    }

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem("missing");
        return;
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        });
        if (stopped) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) {
          video.srcObject = stream;
          await video.play().catch(() => {});
        }
        const track = stream.getVideoTracks()[0];
        const capabilities = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
        torchRef.current?.(!!capabilities.torch);
        scan();
      } catch (e) {
        const name = (e as { name?: string })?.name;
        setProblem(name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "missing" : "failed");
        torchRef.current?.(false);
      }
    }

    // Retour sur l'app : le système a pu couper la caméra, on la relance.
    const onVisible = () => {
      const track = streamRef.current?.getVideoTracks()[0];
      if (document.visibilityState === "visible" && track?.readyState === "ended") setAttempt((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);

    start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [attempt]);

  useEffect(() => {
    const track = streamRef.current?.getVideoTracks()[0];
    track?.applyConstraints({ advanced: [{ torch } as MediaTrackConstraintSet] }).catch(() => {});
  }, [torch]);

  return (
    <View style={[styles.fill, style]}>
      <video ref={videoRef} playsInline muted autoPlay style={videoStyle} aria-label={t("Image de la caméra")} />
      {problem && (
        <View style={styles.problem} accessibilityRole="alert">
          <View style={styles.card}>
            <Text style={[type.small, { color: colors.ink }]}>{t(MESSAGES[problem])}</Text>
            {problem !== "missing" && (
              <Button
                label={t("Réessayer")}
                icon="refresh"
                compact
                onPress={() => {
                  setProblem(null);
                  setAttempt((n) => n + 1);
                }}
              />
            )}
          </View>
        </View>
      )}
    </View>
  );
}

const videoStyle: React.CSSProperties = {
  position: "absolute",
  inset: 0,
  width: "100%",
  height: "100%",
  objectFit: "cover",
  backgroundColor: "#000",
};

const styles = StyleSheet.create({
  fill: { overflow: "hidden", backgroundColor: "#000" },
  problem: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", padding: space.lg },
  card: { backgroundColor: colors.surface, borderRadius: radius.lg, padding: space.lg, gap: space.md, maxWidth: 360 },
});
