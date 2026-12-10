import { useEffect, useRef } from "react";
import { AppState, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Card, T } from "@/components/ui";
import { colors, space } from "@/theme";
import type { KioskSession } from "./api";
import { useKioskLayout } from "./layout";

// A kiosk session is a shift: it ends when the API says it ends, when the tablet
// sits idle for two minutes, or when someone walks away with it (background).
// The IDLE_MS check resets on any touch of the screen.
const IDLE_MS = 2 * 60 * 1000;

export function SessionView({ session, onSignOut }: { session: KioskSession; onSignOut: () => void }) {
  const lastActivity = useRef(0);
  const signingOut = useRef(false);
  const { tablet } = useKioskLayout();

  const endShift = () => {
    if (signingOut.current) return;
    signingOut.current = true;
    onSignOut();
  };

  useEffect(() => {
    lastActivity.current = Date.now();
    const check = setInterval(() => {
      const expired = Date.now() >= session.expiresAt.getTime();
      const idle = Date.now() - lastActivity.current >= IDLE_MS;
      if (expired || idle) endShift();
    }, 5_000);
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") endShift();
    });
    return () => {
      clearInterval(check);
      sub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.expiresAt]);

  const endsAt = session.expiresAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

  // Tablet: one centred shift card. Phones keep the full-width layout below.
  if (tablet) {
    return (
      <SafeAreaView
        style={styles.flex}
        onStartShouldSetResponderCapture={() => {
          lastActivity.current = Date.now();
          return false; // reset the idle timer on any touch, steal nothing
        }}
      >
        <View style={styles.center}>
          <Card accent="blue" style={styles.cardTablet}>
            <T variant="label">Signed in</T>
            <T variant="display">Hi {session.member.name}</T>
            <T style={{ color: colors.muted }}>Your shift session ends at {endsAt}.</T>
            <View style={styles.done}>
              <Button title="Done" large onPress={endShift} />
            </View>
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView
      style={styles.flex}
      onStartShouldSetResponderCapture={() => {
        lastActivity.current = Date.now();
        return false; // reset the idle timer on any touch, steal nothing
      }}
    >
      <View style={styles.body}>
        <T variant="label">Signed in</T>
        <T variant="display">Hi {session.member.name}</T>
        <T style={{ color: colors.muted }}>Your shift session ends at {endsAt}.</T>
        <View style={styles.done}>
          <Button title="Done" large onPress={endShift} />
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { flex: 1, padding: space[6], gap: space[2] },
  done: { marginTop: space[8] },

  // Tablet
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: space[6] },
  cardTablet: { width: "100%", maxWidth: 640, padding: space[8], gap: space[2] },
});
