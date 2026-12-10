import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Alert, Button, T } from "@/components/ui";
import { colors, fonts, minTouch, space } from "@/theme";

const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "C", "0", "⌫"];
const MIN_PIN = 4;
const MAX_PIN = 6;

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
          {[0, 1, 2, 3, 4, 5].map((i) => (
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
});
