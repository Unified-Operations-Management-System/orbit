import { router } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { Button, Input, Shape, T } from "@/components/ui";
import { api } from "@/lib/api";
import { roleFor, roleLabels, useRole, type Role } from "@/lib/role";
import { colors, space, type AreaShape } from "@/theme";

// The same message whichever part was wrong, so the screen never says whether the
// email belongs to a member (matches the web sign-in).
const SIGN_IN_FAILED = "Email or password is incorrect";

// The demo list starts hidden, so the real sign-in is what shows after every reload.
// Testers tap "Show demo roles"; the choice lasts while the app runs. Nothing is saved.
let demoHidden = true;

const demoChoices: { role: Role; blurb: string; shape: AreaShape; color: string }[] = [
  { role: "owner", blurb: "Company setup, members, costs and every area", shape: "circle", color: colors.red },
  { role: "supervisor", blurb: "Team, schedules, production and stock", shape: "square", color: colors.blue },
  { role: "employee", blurb: "My shift, clock in and my tasks", shape: "triangle", color: colors.yellow },
  { role: "hr-admin", blurb: "People, time off and timecards", shape: "quarter", color: colors.muted },
];

export default function SignIn() {
  const { signIn, signInWithToken } = useRole();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Development only: the demo list can be hidden on screen, e.g. to present the real sign-in.
  const [showDemo, setShowDemoState] = useState(() => !demoHidden);
  const setShowDemo = (show: boolean) => {
    demoHidden = !show;
    setShowDemoState(show);
  };

  const passwordSignIn = async () => {
    if (busy) return;
    if (!email.trim() || !password) {
      setError("Enter your work email and password");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.POST("/auth/sign-in", {
        body: { method: "password", email: email.trim(), password },
      });
      if (!data) {
        setError(response.status === 401 || response.status === 422 ? SIGN_IN_FAILED : "Could not sign in. Try again.");
        return;
      }
      setPassword("");
      signInWithToken(data.token, roleFor(data.member.role));
      router.replace("/");
    } catch {
      setError("Could not reach Orbit. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.flex}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
          <View style={styles.brand}>
            <View style={styles.mark}><View style={styles.moon} /></View>
            <T variant="h2">orbit</T>
          </View>
          <T variant="display">Sign in</T>
          <T style={{ color: colors.muted }}>With the work email and password your company gave you.</T>

          <View style={styles.form}>
            <Input
              label="Work email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="email"
              keyboardType="email-address"
              textContentType="emailAddress"
              returnKeyType="next"
            />
            <Input
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete="current-password"
              textContentType="password"
              returnKeyType="go"
              onSubmitEditing={() => void passwordSignIn()}
              error={error ?? undefined}
            />
            <Button title={busy ? "Signing in…" : "Sign in"} disabled={busy} onPress={() => void passwordSignIn()} />
          </View>

          <View style={styles.list}>
            <Pressable role="button" onPress={() => router.push("/kiosk")} style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}>
              <Shape shape="bar" color={colors.ink} size={24} />
              <View style={styles.flex}>
                <T variant="h2">Kiosk mode</T>
                <T style={{ color: colors.muted }}>Shared tablet at the line: badge sign-in</T>
              </View>
              <T variant="h2">→</T>
            </Pressable>
          </View>

          {__DEV__ && !showDemo ? (
            <Pressable role="button" onPress={() => setShowDemo(true)} hitSlop={8} style={styles.demo}>
              <T style={styles.toggle}>Show demo roles</T>
            </Pressable>
          ) : null}
          {__DEV__ && showDemo ? (
            <View style={styles.demo}>
              <View style={styles.demoHeader}>
                <T variant="label">Demo roles</T>
                <Pressable role="button" onPress={() => setShowDemo(false)} hitSlop={8}>
                  <T style={styles.toggle}>Hide demo roles</T>
                </Pressable>
              </View>
              <T style={{ color: colors.muted }}>Development only: skip the password and look around as a seeded member.</T>
              <View style={styles.list}>
                {demoChoices.map((c) => (
                  <Pressable
                    key={c.role}
                    role="button"
                    onPress={() => {
                      signIn(c.role);
                      router.replace("/");
                    }}
                    style={({ pressed }) => [styles.row, pressed && { backgroundColor: colors.surface }]}
                  >
                    <Shape shape={c.shape} color={c.color} size={24} />
                    <View style={styles.flex}>
                      <T variant="h2">{roleLabels[c.role]}</T>
                      <T style={{ color: colors.muted }}>{c.blurb}</T>
                    </View>
                    <T variant="h2">→</T>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { padding: space[6], gap: space[4] },
  brand: { flexDirection: "row", alignItems: "center", gap: space[3], marginBottom: space[6] },
  mark: { width: 32, height: 32, borderRadius: 16, borderWidth: 2, borderColor: colors.ink },
  moon: { position: "absolute", top: -4, right: -4, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.red },
  form: { gap: space[4], marginTop: space[2] },
  demo: { gap: space[1], marginTop: space[6] },
  demoHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  toggle: { color: colors.ink, textDecorationLine: "underline" },
  list: { borderTopWidth: 2, borderTopColor: colors.ink, marginTop: space[4] },
  row: { flexDirection: "row", alignItems: "center", gap: space[4], minHeight: 72, borderBottomWidth: 1, borderBottomColor: colors.line, paddingVertical: space[3] },
});
