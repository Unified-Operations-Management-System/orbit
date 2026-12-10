// status-tag.tsx
import { View } from "react-native";
import { colors, fonts, space, tones, type Tone } from "@/theme";
import { Shape } from "./area-icon";
import { T } from "./text";

/** Shape + label for a status tone (docs/design/README.md "Status vocabulary"); colour is never the only signal. */
export function StatusTag({ tone, label, strike }: { tone: Tone; label: string; strike?: boolean }) {
  const t = tones[tone];
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: space[1] }}>
      {t.shape === "check" ? (
        <T aria-hidden style={{ fontFamily: fonts.bold }}>
          ✓
        </T>
      ) : (
        <Shape shape={t.shape} color={colors[t.color]} size={10} />
      )}
      <T style={{ color: colors[t.text], fontFamily: fonts.bold, textDecorationLine: strike ? "line-through" : undefined }}>{label}</T>
    </View>
  );
}
