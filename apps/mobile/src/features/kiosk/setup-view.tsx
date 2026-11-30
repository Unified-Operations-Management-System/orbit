import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Card, Input, T } from "@/components/ui";
import { colors, space } from "@/theme";
import { useKioskLayout } from "./layout";
import { defaultDeviceName, saveDevice } from "./storage";

// Once per tablet: register the device token the owner generated (Organization →
// kiosk devices). The name is what the idle screen shows to whoever walks up.
export function SetupView({ onSaved }: { onSaved: () => void }) {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { tablet } = useKioskLayout();

  const register = async () => {
    const trimmed = token.trim();
    if (!trimmed) return setError("Paste the device token from Organization.");
    setError(undefined);
    setBusy(true);
    await saveDevice(trimmed, name.trim() || defaultDeviceName(trimmed));
    setBusy(false);
    onSaved();
  };

  const form = (
    <>
      <T variant="display">Set up this tablet</T>
      <T style={{ color: colors.muted }}>
        Paste the kiosk device token an owner generated for this tablet. It is stored in the device keychain.
      </T>
      <Input label="Device token" value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} error={error} />
      <Input label="Tablet name (optional)" value={name} onChangeText={setName} placeholder="Line 1 tablet" autoCapitalize="none" autoCorrect={false} />
      <Button title={busy ? "Saving…" : "Register tablet"} onPress={() => void register()} disabled={busy} />
    </>
  );

  // Tablet: the form sits on one centred card. Phones keep the bare layout below.
  if (tablet) {
    return (
      <SafeAreaView style={styles.flex}>
        <View style={styles.center}>
          <Card accent="red" style={styles.cardTablet}>
            {form}
          </Card>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.flex}>
      <View style={styles.body}>{form}</View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { padding: space[6], gap: space[6] },

  // Tablet
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: space[6] },
  cardTablet: { width: "100%", maxWidth: 640, padding: space[8], gap: space[6] },
});
