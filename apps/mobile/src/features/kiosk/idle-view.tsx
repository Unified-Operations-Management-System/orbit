import { useEffect, useRef, useState } from "react";
import { CameraView, useCameraPermissions } from "expo-camera";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Input, T } from "@/components/ui";
import { colors, space } from "@/theme";
import { loadNfc } from "./nfc";
import { parseBadgePayload, type BadgeScan } from "./api";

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

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  header: { padding: space[6], paddingBottom: space[3], gap: space[1] },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: space[3] },
  cameraWrap: { flex: 1, overflow: "hidden" },
  camera: { flex: 1 },
  center: { padding: space[6], gap: space[3] },
  dev: { padding: space[6], gap: space[2] },
});
