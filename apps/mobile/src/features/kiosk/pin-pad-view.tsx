import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Alert, Avatar, Button, T } from "@/components/ui";
import { colors, fonts, minTouch, space } from "@/theme";
import { useKioskLayout } from "./layout";

const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"];
const MIN_PIN = 4;
const MAX_PIN = 6;
const dots = [0, 1, 2, 3, 4, 5];

/**
 * Asks for the PIN behind the badge: 4–6 digits on a large keypad, shown as
 * masked dots. Every rejection says the same thing — never which one was wrong.
 */
export function PinPadView({
  failures,
  busy,
  onSubmit,
  onCancel,
}: {
  failures: number;
  busy: boolean;
  onSubmit: (pin: string) => void;
  onCancel: () => void;
}) {
  const [pin, setPin] = useState("");
  const layout = useKioskLayout();

  const press = (key: string) => {
    if (busy) return;
    if (key === "C") return setPin("");
    if (key === "⌫") return setPin((p) => p.slice(0, -1));
    setPin((p) => (p.length < MAX_PIN ? p + key : p));
  };

  const submit = () => {
    if (pin.length < MIN_PIN || busy) return;
    onSubmit(pin);
  };

  // Tablet: the badge on one side, the keypad on the other. Phones keep the
  // single-column layout below.
  if (layout.tablet) {
    return (
      <SafeAreaView style={styles.flex}>
        <View style={[styles.split, layout.landscape ? styles.splitRow : styles.splitColumn]}>
          <View style={[styles.identityPane, layout.landscape ? [styles.half, styles.identityLandscape] : styles.identityPortrait]}>
            <T variant="label">Signing in</T>
            <Avatar name="Orbit badge" size={layout.landscape ? 160 : 120} />
            <T variant="display" style={styles.identityTitle}>
              Badge scanned
            </T>
            <T style={styles.mutedCenter}>Confirm the PIN that goes with this badge to start your shift.</T>
          </View>

          <View style={styles.pinPane}>
            <View style={styles.header}>
              <T variant="display">Enter your PIN</T>
              {failures > 0 ? (
                <Alert tone="error" title="Badge or PIN not accepted" message="Check the badge and the PIN, then try again." />
              ) : null}
              {failures >= 3 ? (
                <Alert tone="warning" title="Ask your supervisor" message="After three failed attempts this badge needs help to sign in." />
              ) : null}
            </View>
            <View style={[styles.dots, styles.dotsTablet]} accessibilityLabel="PIN entry">
              {dots.map((i) => (
                <View key={i} style={[styles.dotTablet, i < pin.length && styles.dotFilled]} />
              ))}
            </View>
            <View style={styles.padTablet}>
              {keys.map((key) => (
                <Pressable key={key} role="button" onPress={() => press(key)} style={({ pressed }) => [styles.keyTablet, pressed && styles.keyPressed]}>
                  <T style={styles.keyLabelTablet}>{key}</T>
                </Pressable>
              ))}
            </View>
            <View style={styles.actions}>
              <Button variant="ghost" title="Different badge" onPress={onCancel} disabled={busy} />
              <Button title="Sign in" onPress={submit} disabled={pin.length < MIN_PIN || busy} />
            </View>
          </View>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.flex}>
      <View style={styles.body}>
        <View style={styles.header}>
          <T variant="display">Enter your PIN</T>
          {failures > 0 ? (
            <Alert tone="error" title="Badge or PIN not accepted" message="Check the badge and the PIN, then try again." />
          ) : null}
          {failures >= 3 ? (
            <Alert tone="warning" title="Ask your supervisor" message="After three failed attempts this badge needs help to sign in." />
          ) : null}
        </View>
        <View style={styles.dots} accessibilityLabel="PIN entry">
          {dots.map((i) => (
            <View key={i} style={[styles.dot, i < pin.length && styles.dotFilled]} />
          ))}
        </View>
        <View style={styles.pad}>
          {keys.map((key) => (
            <Pressable key={key} role="button" onPress={() => press(key)} style={({ pressed }) => [styles.key, pressed && styles.keyPressed]}>
              <T style={styles.keyLabel}>{key}</T>
            </Pressable>
          ))}
        </View>
        <View style={styles.actions}>
          <Button variant="ghost" title="Different badge" onPress={onCancel} disabled={busy} />
          <Button title="Sign in" onPress={submit} disabled={pin.length < MIN_PIN || busy} />
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { flex: 1, padding: space[6], gap: space[4] },
  header: { gap: space[2] },
  dots: { flexDirection: "row", justifyContent: "center", gap: space[3], minHeight: minTouch, alignItems: "center" },
  dot: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: colors.ink },
  dotFilled: { backgroundColor: colors.ink },
  pad: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[2], flex: 1, alignContent: "center" },
  key: {
    width: "30%",
    minHeight: 64,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  keyPressed: { backgroundColor: colors.line },
  keyLabel: { fontFamily: fonts.extraBold, fontSize: 28, lineHeight: 36 },
  actions: { flexDirection: "row", justifyContent: "center", gap: space[3] },

  // Tablet
  split: { flex: 1 },
  splitRow: { flexDirection: "row" },
  splitColumn: { flexDirection: "column" },
  identityPane: {
    alignItems: "center",
    justifyContent: "center",
    gap: space[4],
    padding: space[8],
    backgroundColor: colors.surface,
  },
  half: { flex: 1 },
  identityLandscape: { borderRightWidth: 1, borderRightColor: colors.line },
  identityPortrait: { borderBottomWidth: 1, borderBottomColor: colors.line },
  identityTitle: { textAlign: "center" },
  mutedCenter: { color: colors.muted, textAlign: "center", maxWidth: 360 },
  pinPane: { flex: 1, padding: space[8], gap: space[6], justifyContent: "center" },
  dotsTablet: { gap: space[4], minHeight: 32 },
  dotTablet: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: colors.ink },
  padTablet: {
    width: "100%",
    maxWidth: 460,
    alignSelf: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space[3],
  },
  keyTablet: {
    width: "30%",
    minHeight: 88,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.line,
  },
  keyLabelTablet: { fontFamily: fonts.extraBold, fontSize: 32, lineHeight: 40 },
});
