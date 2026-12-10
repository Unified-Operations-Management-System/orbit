import { useEffect, useRef, useState } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Input, Shape, T } from "@/components/ui";
import { colors, fonts, space } from "@/theme";
import { loadNfc } from "./nfc";
import { parseBadgePayload, type BadgeScan } from "./api";
import { useKioskLayout } from "./layout";

const STEPS = [
  "Scan the QR on your badge, or tap the badge on the reader.",
  "Enter the 4–6 digit PIN that goes with it.",
  "Your shift starts. Tap Done when you leave the line.",
];

/**
 * Waits for a badge: a live camera scan of an Orbit badge QR, or a tapped NFC
 * tag where the device supports NFC (never in Expo Go or on web). In dev builds
 * the badge code can be typed instead, so simulators work too.
 */
export function IdleView({
  deviceName,
  onBadge,
  onReset,
}: {
  deviceName: string;
  onBadge: (badge: BadgeScan) => void;
  onReset: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [nfc, setNfc] = useState(false);
  const [devCode, setDevCode] = useState("");
  const scanning = useRef(false);
  const badgeHandler = useRef(onBadge);
  const layout = useKioskLayout();

  // Register NFC only where the native module actually exists; hide the button otherwise.
  useEffect(() => {
    badgeHandler.current = onBadge;
  }, [onBadge]);

  useEffect(() => {
    let live = true;
    let mod: NonNullable<Awaited<ReturnType<typeof loadNfc>>> | null = null;
    void (async () => {
      mod = await loadNfc();
      if (!mod || !live) return;
      try {
        await mod.default.start();
        if (!(await mod.default.isSupported()) || !live) return;
        await mod.default.registerTagEvent({ alertMessage: "Tap your Orbit badge" });
        mod.default.setEventListener(mod.NfcEvents.DiscoverTag, (evt) => {
          if (live && evt?.id && !scanning.current) {
            scanning.current = true;
            badgeHandler.current({ method: "badge_nfc", nfcUid: evt.id });
          }
        });
        setNfc(true);
      } catch {
        setNfc(false); // adapter off, module broken — the QR scanner still works
      }
    })();
    return () => {
      live = false;
      void mod?.default.unregisterTagEvent().catch(() => {});
    };
  }, []);

  const onQr = ({ data }: { data: string }) => {
    if (scanning.current) return;
    const code = parseBadgePayload(data);
    if (!code) return; // some other QR: keep scanning
    scanning.current = true;
    onBadge({ method: "badge_qr", badgeCode: code });
  };

  const onDevBadge = () => {
    if (!devCode.trim() || scanning.current) return;
    scanning.current = true;
    onBadge({ method: "badge_qr", badgeCode: devCode.trim() });
  };

  // Tablet: scanner on one side, clock and instructions on the other. Phones keep
  // the single-column layout below.
  if (layout.tablet) {
    return (
      <SafeAreaView style={styles.flex}>
        <View style={[styles.split, layout.landscape ? styles.splitRow : styles.splitColumn]}>
          <View style={styles.scanPane}>
            <View style={styles.cameraFrame}>
              {permission === null ? (
                <View style={styles.cameraPlaceholder} />
              ) : permission.granted ? (
                <CameraView style={styles.camera} barcodeScannerSettings={{ barcodeTypes: ["qr"] }} onBarcodeScanned={(e) => onQr(e)} />
              ) : (
                <View style={styles.permission}>
                  <T style={styles.mutedCenter}>The camera is needed to read badge QR codes.</T>
                  <Button title="Allow camera" onPress={() => void requestPermission()} />
                </View>
              )}
            </View>
            <View style={styles.tapRow}>
              <BadgeIllustration width={layout.landscape ? 116 : 96} />
              <View style={styles.tapCopy}>
                <T variant="h2">{nfc ? "Tap your badge" : "Scan your badge"}</T>
                <T style={styles.muted}>
                  {nfc ? "Hold it flat against the reader until it beeps." : "Hold the badge QR code inside the frame."}
                </T>
              </View>
            </View>
          </View>

          <View style={[styles.infoPane, layout.landscape ? [styles.half, styles.infoLandscape] : styles.infoPortrait]}>
            <Clock />
            <View style={styles.siteBlock}>
              <T variant="label">Site</T>
              <T variant="h2">{deviceName}</T>
            </View>
            <View style={styles.steps}>
              <T variant="label">How it works</T>
              {STEPS.map((step, i) => (
                <View key={step} style={styles.step}>
                  <View style={styles.stepNumber}>
                    <T style={styles.stepNumberLabel}>{i + 1}</T>
                  </View>
                  <T style={styles.stepText}>{step}</T>
                </View>
              ))}
            </View>
            {__DEV__ ? (
              <View style={styles.devTablet}>
                <T variant="label">Dev: enter badge code</T>
                <Input label="Badge code" value={devCode} onChangeText={setDevCode} autoCapitalize="none" placeholder="dev-badge-jordan" />
                <Button title="Use this badge" onPress={onDevBadge} />
              </View>
            ) : null}
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.flex}>
      <View style={styles.header}>
        <View style={styles.headerRow}>
          <T variant="h2">{deviceName}</T>
          <Button variant="ghost" title="Reset tablet" onPress={onReset} />
        </View>
        <T variant="display">Scan your badge</T>
      </View>
      {permission === null ? (
        <View style={styles.center} />
      ) : permission.granted ? (
        <View style={styles.cameraWrap}>
          <CameraView
            style={styles.camera}
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            onBarcodeScanned={(e) => onQr(e)}
          />
        </View>
      ) : (
        <View style={styles.center}>
          <T style={{ color: colors.muted, textAlign: "center" }}>The camera is needed to read badge QR codes.</T>
          <Button title="Allow camera" onPress={() => void requestPermission()} />
        </View>
      )}
      {nfc ? (
        <View style={styles.center}>
          <T variant="h2">…or tap the badge on the reader</T>
        </View>
      ) : null}
      {__DEV__ ? (
        <View style={styles.dev}>
          <T variant="label">Dev: enter badge code</T>
          <Input label="Badge code" value={devCode} onChangeText={setDevCode} autoCapitalize="none" placeholder="dev-badge-jordan" />
          <Button title="Use this badge" onPress={onDevBadge} />
        </View>
      ) : null}
    </SafeAreaView>
  );
}

/** Wall clock on the idle half: the person walking up sees the site's time. */
function Clock() {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const tick = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(tick);
  }, []);

  return (
    <View style={styles.clockBlock}>
      <T style={styles.clock}>{now.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}</T>
      <T style={styles.clockDate}>{now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</T>
    </View>
  );
}

/** Flat badge drawn from the shared tokens: red top bar, Bauhaus shapes, barcode. */
function BadgeIllustration({ width }: { width: number }) {
  const height = Math.round(width * 1.34);
  const shape = Math.round(width * 0.16);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.badge, { width, height }]}
    >
      <View style={styles.badgeBar} />
      <View style={styles.badgeBody}>
        <View style={styles.badgeShapes}>
          <Shape shape="circle" color={colors.ink} size={shape} />
          <Shape shape="square" color={colors.blue} size={shape} />
          <Shape shape="triangle" color={colors.yellow} size={shape} />
        </View>
        <T style={[styles.badgeWord, { fontSize: Math.round(width * 0.15) }]}>ORBIT</T>
        <View style={styles.badgeLines}>
          <View style={[styles.badgeLine, { width: "70%" }]} />
          <View style={[styles.badgeLine, { width: "45%" }]} />
        </View>
        <View style={styles.badgeBarcode}>
          {[3, 1, 2, 1, 4, 1, 2, 3, 1, 2, 1, 3].map((w, i) => (
            <View key={i} style={[styles.badgeBarLine, { width: w }]} />
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  header: { padding: space[6], paddingBottom: space[3], gap: space[1] },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] },
  cameraWrap: { flex: 1, overflow: "hidden" },
  camera: { flex: 1 },
  center: { padding: space[6], gap: space[3] },
  dev: { padding: space[6], gap: space[2] },

  // Tablet
  split: { flex: 1 },
  splitRow: { flexDirection: "row" },
  splitColumn: { flexDirection: "column" },
  scanPane: { flex: 1, padding: space[6], gap: space[4] },
  cameraFrame: { flex: 1, minHeight: 220, borderWidth: 4, borderColor: colors.ink, overflow: "hidden", backgroundColor: colors.ink },
  cameraPlaceholder: { flex: 1, backgroundColor: colors.surface },
  permission: { flex: 1, justifyContent: "center", alignItems: "center", gap: space[3], padding: space[6], backgroundColor: colors.surface },
  mutedCenter: { color: colors.muted, textAlign: "center" },
  tapRow: { flexDirection: "row", alignItems: "center", gap: space[6] },
  tapCopy: { flex: 1, gap: space[1] },
  muted: { color: colors.muted },
  half: { flex: 1 },
  infoPane: { padding: space[6], gap: space[6], justifyContent: "space-between", backgroundColor: colors.surface },
  infoLandscape: { borderLeftWidth: 1, borderLeftColor: colors.line },
  infoPortrait: { borderTopWidth: 1, borderTopColor: colors.line },
  clockBlock: { gap: space[1] },
  clock: { fontFamily: fonts.extraBold, fontSize: 72, lineHeight: 76 },
  clockDate: { color: colors.muted },
  siteBlock: { gap: space[1] },
  steps: { gap: space[3] },
  step: { flexDirection: "row", alignItems: "center", gap: space[3] },
  stepNumber: { width: 28, height: 28, backgroundColor: colors.ink, alignItems: "center", justifyContent: "center" },
  stepNumberLabel: { color: colors.paper, fontFamily: fonts.bold, fontSize: 14 },
  stepText: { flex: 1 },
  devTablet: { gap: space[2], maxWidth: 360 },

  // Badge illustration
  badge: { borderWidth: 2, borderColor: colors.ink, backgroundColor: colors.paper, overflow: "hidden" },
  badgeBar: { height: 10, backgroundColor: colors.red },
  badgeBody: { flex: 1, padding: space[3], justifyContent: "space-between" },
  badgeShapes: { flexDirection: "row", gap: space[1] },
  badgeWord: { fontFamily: fonts.extraBold, letterSpacing: 2 },
  badgeLines: { gap: space[1] },
  badgeLine: { height: 4, backgroundColor: colors.line },
  badgeBarcode: { flexDirection: "row", alignItems: "flex-end", gap: 2, height: 20 },
  badgeBarLine: { height: 20, backgroundColor: colors.ink },
});
