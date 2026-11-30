import { router } from "expo-router";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { PageHeader, T } from "@/components/ui";
import { colors, fonts, minTouch, space } from "@/theme";

/** Width at which an organization screen splits into two panes (iPad landscape). */
export const SPLIT_AT = 900;

export function useIsWide(): boolean {
  const { width } = useWindowDimensions();
  return width >= SPLIT_AT;
}

/**
 * Two panes side by side on a wide screen, stacked otherwise. On phones the
 * right pane simply doesn't render, so screens behave exactly as single-column.
 */
export function TwoPane({ wide, left, right }: { wide: boolean; left: ReactNode; right?: ReactNode }) {
  if (!wide || !right) return <>{left}</>;
  return (
    <View style={styles.split}>
      <View style={styles.pane}>{left}</View>
      <View style={styles.pane}>{right}</View>
    </View>
  );
}

/**
 * The organization screen shell. The root Stack hides headers, so each screen
 * draws its own back link and title (same pattern as HR).
 */
export function OrgScreen({ eyebrow, title, backLabel = "Home", children }: { eyebrow: string; title: string; backLabel?: string; children: ReactNode }) {
  return (
    <SafeAreaView edges={["top"]} style={styles.flex}>
      <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
          <Pressable
            role="button"
            accessibilityLabel={backLabel}
            onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))}
            style={styles.back}
          >
            <T style={styles.backLabel}>← {backLabel}</T>
          </Pressable>
          <PageHeader eyebrow={eyebrow} title={title} />
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.paper },
  body: { padding: space[6], gap: space[3] },
  back: { minHeight: minTouch, justifyContent: "center", alignSelf: "flex-start" },
  backLabel: { fontFamily: fonts.bold, color: colors.muted },
  split: { flexDirection: "row", alignItems: "flex-start", gap: space[6] },
  pane: { flex: 1, minWidth: 0 },
});
