// status-pill.tsx
import { statuses, type Status, type Tone } from "@/theme";
import { StatusTag } from "./status-tag";

// The four process statuses rendered through the shared StatusTag.
const statusTone: Record<Status, Tone> = {
  onTrack: "positive",
  slowed: "attention",
  stalled: "negative",
  done: "done",
};

export function StatusPill({ status }: { status: Status }) {
  return <StatusTag tone={statusTone[status]} label={statuses[status].label} />;
}
