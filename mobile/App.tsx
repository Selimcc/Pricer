import { Barlow_400Regular } from "@expo-google-fonts/barlow/400Regular";
import { Barlow_500Medium } from "@expo-google-fonts/barlow/500Medium";
import { Barlow_600SemiBold } from "@expo-google-fonts/barlow/600SemiBold";
import { Barlow_700Bold } from "@expo-google-fonts/barlow/700Bold";
import { BarlowCondensed_700Bold } from "@expo-google-fonts/barlow-condensed/700Bold";
import { BarlowCondensed_800ExtraBold } from "@expo-google-fonts/barlow-condensed/800ExtraBold";
import Ionicons from "@expo/vector-icons/Ionicons";
import { useFonts } from "expo-font";
import { StatusBar } from "expo-status-bar";
import React, { useEffect } from "react";
import { ActivityIndicator, BackHandler, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { ErrorBoundary } from "./src/components/ErrorBoundary";
import { API_URL } from "./src/config";
import { installGlobalErrorHandlers } from "./src/errors";
import { msg, t } from "./src/i18n";
import { isWeb } from "./src/platform";
import { CreateProductScreen } from "./src/screens/CreateProductScreen";
import { DealsScreen } from "./src/screens/DealsScreen";
import { HomeScreen } from "./src/screens/HomeScreen";
import { ListScreen } from "./src/screens/ListScreen";
import { ProductScreen } from "./src/screens/ProductScreen";
import { ProfileScreen } from "./src/screens/ProfileScreen";
import { ReceiptScreen } from "./src/screens/ReceiptScreen";
import { ScannerScreen } from "./src/screens/ScannerScreen";
import { StoreScreen } from "./src/screens/StoreScreen";
import { StoresScreen } from "./src/screens/StoresScreen";
import { ImportScreen } from "./src/screens/ImportScreen";
import { WelcomeScreen } from "./src/screens/WelcomeScreen";
import { AppProvider, type Route, type Tab, useApp } from "./src/state";
import { colors, fonts, radius, space } from "./src/theme";
import "./src/webScanner";

installGlobalErrorHandlers();

export default function App() {
  const [fontsLoaded, fontError] = useFonts({
    Barlow_400Regular,
    Barlow_500Medium,
    Barlow_600SemiBold,
    Barlow_700Bold,
    BarlowCondensed_700Bold,
    BarlowCondensed_800ExtraBold,
  });

  // En cas d'échec de chargement des polices, on continue avec celles du système.
  if (!fontsLoaded && !fontError) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={colors.ink} />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <AppProvider>
        <StatusBar style="dark" />
        <WebFrame>
          <ErrorBoundary>
            <Root />
          </ErrorBoundary>
        </WebFrame>
      </AppProvider>
    </SafeAreaProvider>
  );
}

/** Version web sur grand écran : l'app garde la largeur d'un téléphone, centrée. */
function WebFrame({ children }: { children: React.ReactNode }) {
  if (!isWeb) return <>{children}</>;
  return (
    <View style={styles.webPage}>
      <View style={styles.webColumn}>{children}</View>
    </View>
  );
}

/** Page d'import des prix des courses (app web seulement) : https://<app>/import */
const IMPORT_PAGE = Platform.OS === "web" && typeof window !== "undefined" && /^\/import\/?$/.test(window.location.pathname);

function Root() {
  const { ready, tab, stack, pop, access, apiKey, serverUrl, language } = useApp();

  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (stack.length > 0) {
        pop();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [stack.length, pop]);

  if (!ready) {
    return (
      <View style={[styles.root, styles.center]}>
        <ActivityIndicator color={colors.ink} />
      </View>
    );
  }

  // Il faut une clé d'accès : écran d'accueil. Sans clé enregistrée sur l'API en ligne, on
  // l'affiche tout de suite plutôt qu'après la vérification (pas d'éclair de l'accueil), et
  // aussi hors ligne : sans clé, rien ne pourrait s'afficher.
  const needsKey = access === "key_required" || (access !== "ok" && !apiKey && serverUrl === API_URL);
  // Changement de langue : tout l'écran est redessiné (les libellés sont lus à l'affichage)
  if (needsKey) {
    return (
      <View style={styles.root} key={language}>
        <WelcomeScreen />
        <ToastView />
      </View>
    );
  }

  if (IMPORT_PAGE) {
    return (
      <View style={styles.root} key={language}>
        <ImportScreen />
        <ToastView />
      </View>
    );
  }

  const top = stack[stack.length - 1];
  const routeKey = top ? stack.length + JSON.stringify(top) : "";
  return (
    <View style={styles.root} key={language}>
      {top ? (
        <ErrorBoundary key={routeKey} onBack={pop}>
          <RouteView route={top} />
        </ErrorBoundary>
      ) : (
        <>
          <View style={{ flex: 1 }}>
            <ErrorBoundary key={tab}>
              <TabView tab={tab} />
            </ErrorBoundary>
          </View>
          <Banners />
          <TabBar />
        </>
      )}
      {top ? <Banners bottomInset /> : null}
      <ToastView />
    </View>
  );
}

/** Hors ligne, nouvelle version prête : un bandeau discret en bas de l'écran. */
function Banners({ bottomInset }: { bottomInset?: boolean }) {
  const { online, updateReady, applyUpdate } = useApp();
  const insets = useSafeAreaInsets();
  if (online && !updateReady) return null;
  return (
    <View style={[styles.banners, bottomInset && { paddingBottom: insets.bottom }]}>
      {!online && (
        <View style={styles.offline} accessibilityLiveRegion="polite">
          <Ionicons name="cloud-offline-outline" size={16} color={colors.white} />
          <Text style={styles.offlineText}>{t("Hors ligne : tu vois les dernières données enregistrées.")}</Text>
        </View>
      )}
      {updateReady && (
        <View style={styles.update} accessibilityLiveRegion="polite">
          <Ionicons name="sparkles-outline" size={18} color={colors.promoInk} />
          <Text style={styles.updateText}>{t("Une nouvelle version de Pricer est prête.")}</Text>
          <Pressable onPress={applyUpdate} style={styles.updateButton} accessibilityRole="button">
            <Text style={styles.updateButtonText}>{t("Mettre à jour")}</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function TabView({ tab }: { tab: Tab }) {
  switch (tab) {
    case "home":
      return <HomeScreen />;
    case "list":
      return <ListScreen />;
    case "stores":
      return <StoresScreen />;
    case "me":
      return <ProfileScreen />;
  }
}

function RouteView({ route }: { route: Route }) {
  switch (route.name) {
    case "scanner":
      return <ScannerScreen mode={route.mode} />;
    case "product":
      return <ProductScreen ean={route.ean} intent={route.intent} />;
    case "deals":
      return <DealsScreen />;
    case "store":
      return <StoreScreen id={route.id} />;
    case "createProduct":
      return <CreateProductScreen ean={route.ean} />;
    case "receipt":
      return <ReceiptScreen id={route.id} />;
  }
}

type IconName = keyof typeof Ionicons.glyphMap;

const TABS: { key: Tab; label: string; icon: IconName; active: IconName }[] = [
  { key: "home", label: msg("Accueil"), icon: "home-outline", active: "home" },
  { key: "list", label: msg("Ma liste"), icon: "cart-outline", active: "cart" },
  { key: "stores", label: msg("Magasins"), icon: "storefront-outline", active: "storefront" },
  { key: "me", label: msg("Moi"), icon: "person-outline", active: "person" },
];

function TabBar() {
  const { tab, setTab, push } = useApp();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.tabBar, { paddingBottom: Math.max(insets.bottom, space.sm) }]}>
      {TABS.slice(0, 2).map((item) => (
        <TabButton key={item.key} tab={item} selected={tab === item.key} onPress={() => setTab(item.key)} />
      ))}
      <Pressable
        onPress={() => push({ name: "scanner", mode: "lookup" })}
        style={({ pressed }) => [styles.scanTab, pressed && { transform: [{ scale: 0.96 }] }]}
        accessibilityRole="button"
        accessibilityLabel={t("Scanner un produit")}
      >
        <Ionicons name="scan" size={28} color={colors.ink} />
      </Pressable>
      {TABS.slice(2).map((item) => (
        <TabButton key={item.key} tab={item} selected={tab === item.key} onPress={() => setTab(item.key)} />
      ))}
    </View>
  );
}

function TabButton({ tab, selected, onPress }: { tab: (typeof TABS)[number]; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      style={styles.tab}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={t(tab.label)}
    >
      <Ionicons name={selected ? tab.active : tab.icon} size={23} color={selected ? colors.ink : colors.muted} />
      <Text style={[styles.tabText, selected && { color: colors.ink, fontFamily: fonts.semibold }]}>{t(tab.label)}</Text>
    </Pressable>
  );
}

function ToastView() {
  const { toast } = useApp();
  const insets = useSafeAreaInsets();
  if (!toast) return null;
  const bg = toast.kind === "error" ? colors.bad : toast.kind === "success" ? colors.good : colors.navy;
  return (
    <View pointerEvents="none" style={[styles.toastWrap, { top: insets.top + space.sm }]}>
      <View style={[styles.toast, { backgroundColor: bg }]} accessibilityLiveRegion="polite">
        <Ionicons
          name={toast.kind === "error" ? "alert-circle" : toast.kind === "success" ? "checkmark-circle" : "information-circle"}
          size={20}
          color={colors.white}
        />
        <Text style={styles.toastText}>{toast.message}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  webPage: { flex: 1, alignItems: "center", backgroundColor: "#D5DBE6" },
  webColumn: {
    flex: 1,
    width: "100%",
    maxWidth: 480,
    backgroundColor: colors.bg,
    overflow: "hidden",
    shadowColor: "#14213D",
    shadowOpacity: 0.12,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 0 },
  },
  banners: { gap: 1 },
  offline: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    backgroundColor: colors.inkSoft,
  },
  offlineText: { flex: 1, fontFamily: fonts.medium, fontSize: 13, color: colors.white },
  update: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    paddingHorizontal: space.lg,
    paddingVertical: space.sm,
    backgroundColor: colors.promo,
  },
  updateText: { flex: 1, fontFamily: fonts.semibold, fontSize: 14, color: colors.promoInk },
  updateButton: { backgroundColor: colors.navy, borderRadius: radius.pill, paddingHorizontal: space.md, paddingVertical: 6 },
  updateButtonText: { fontFamily: fonts.semibold, fontSize: 13, color: colors.white },
  center: { alignItems: "center", justifyContent: "center" },
  tabBar: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    paddingTop: space.sm,
  },
  tab: { flex: 1, alignItems: "center", gap: 2, paddingVertical: 2 },
  tabText: { fontFamily: fonts.medium, fontSize: 11, color: colors.muted },
  scanTab: {
    width: 58,
    height: 58,
    borderRadius: 18,
    backgroundColor: colors.promo,
    alignItems: "center",
    justifyContent: "center",
    marginTop: -22,
    marginHorizontal: space.xs,
    borderWidth: 4,
    borderColor: colors.bg,
  },
  toastWrap: { position: "absolute", left: space.lg, right: space.lg, alignItems: "center" },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    borderRadius: 12,
    paddingHorizontal: space.lg,
    paddingVertical: space.md,
    maxWidth: 520,
  },
  toastText: { flex: 1, fontFamily: fonts.semibold, fontSize: 15, color: colors.white },
});
