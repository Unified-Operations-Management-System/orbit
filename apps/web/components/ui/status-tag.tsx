import { colors, tones, type Tone } from "@orbit/design-tokens";
import { Shape } from "./area-icon";

/** Shape + label for a status tone (docs/design/README.md "Status vocabulary"); colour is never the only signal. */
export function StatusTag({ tone, label, strike }: { tone: Tone; label: string; strike?: boolean }) {
  const t = tones[tone];
  return (
    <span className={`inline-flex items-center gap-1.5 text-sm font-bold${strike ? " line-through" : ""}`}>
      {t.shape === "check" ? <span aria-hidden>✓</span> : <Shape shape={t.shape} color={colors[t.color]} size={10} />}
      <span style={{ color: colors[t.text] }}>{label}</span>
    </span>
  );
}
