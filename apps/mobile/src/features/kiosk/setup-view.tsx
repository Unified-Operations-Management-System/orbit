import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Input, T } from "@/components/ui";
import { colors, space } from "@/theme";
import { defaultDeviceName, saveDevice } from "./storage";

// Once per tablet: register the device token the owner generated (Organization →
// kiosk devices). The name is what the idle screen shows to whoever walks up.
export function SetupView({ onSaved }: { onSaved: () => void }) {
  const [token, setToken] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const register = async () => {
    const trimmed = token.trim();
    if (!trimmed) return setError("Paste the device token from Organization.");
    setError(undefined);
    setBusy(true);
    await saveDevice(trimmed, name.trim() || defaultDeviceName(trimmed));
    setBusy(false);
    onSaved();
  };

  return (
    <SafeAreaView style={styles.flex}>
      <View style={styles.body}>
        <T variant="display">Set up this tablet</T>
        <T style={{ color: colors.muted }}>
          Paste the kiosk device token an owner generated for this tablet. It is stored in the device keychain.
        </T>
        <Input label="Device token" value={token} onChangeText={setToken} autoCapitalize="none" autoCorrect={false} error={error} />
        <Input label="Tablet name (optional)" value={name} onChangeText={setName} placeholder="Line 1 tablet" autoCapitalize="none" autoCorrect={false} />
        <Button title={busy ? "Saving…" : "Register tablet"} onPress={() => void register()} disabled={busy} />
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { padding: space[6], gap: space[6] },
});
