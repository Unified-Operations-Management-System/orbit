"use client";

import { useState } from "react";
import { Alert, Button, DateInput, Dialog, Select, Textarea } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, timeOffKinds, type LeaveBalance, type TimeOffKind } from "../api";
import { daysBetween, formatDays } from "../format";

const pad2 = (n: number) => String(n).padStart(2, "0");
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/** Local midnight of "YYYY-MM-DD", `plus` days later, as an ISO instant. */
const midnight = (day: string, plus = 0) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d + plus).toISOString();
};

// Ask for time off (SCRUM-16): whole days, first to last, with a kind and an optional note.
// The API checks the dates and overlaps with earlier requests; the form shows its answer.
export function TimeOffDialog({
  balances,
  year,
  onDone,
  onClose,
}: {
  balances: LeaveBalance[];
  year?: number;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const { role } = useRole();
  const [first, setFirst] = useState("");
  const [last, setLast] = useState("");
  const [kind, setKind] = useState<TimeOffKind>("Vacation");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const lastDay = last || first;
  const backwards = !!first && !!last && last < first;
  const left = balances.find((b) => b.kind === kind);
  // The API checks each year a request touches; here, warn only when it stays in this one.
  const sameYear = !!first && Number(lastDay.slice(0, 4)) === year;
  const asking = first && !backwards && sameYear ? daysBetween(midnight(first), midnight(lastDay, 1)) : 0;

  const send = async () => {
    setTried(true);
    if (!role || !first || backwards) return;
    setBusy(true);
    const startsAt = midnight(first);
    const endsAt = midnight(lastDay, 1);
    const { error } = await browserApi.POST("/hr/time-off", {
      headers: authHeaders(role),
      body: { startsAt, endsAt, kind, note: note.trim() },
    });
    setBusy(false);
    if (error) return setError(problemMessage(error));
    onDone(`Asked for ${kind.toLowerCase()} on ${formatDays(startsAt, endsAt)}. Your supervisor will review it.`);
  };

  return (
    <Dialog open onClose={onClose} title="Ask for time off">
      <div className="mb-4 flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <DateInput label="First day" value={first} min={today()} onChange={setFirst} error={tried && !first ? "Required" : undefined} />
          <DateInput
            label="Last day"
            hint="Leave empty for one day"
            value={last}
            min={first || today()}
            onChange={setLast}
            error={tried && backwards ? "Must be on or after the first day" : undefined}
          />
        </div>
        <Select
          label="Kind"
          value={kind}
          onChange={(v) => setKind(v as TimeOffKind)}
          options={timeOffKinds.map((k) => ({ value: k, label: k }))}
          hint={left ? `${left.remaining} ${kind.toLowerCase()} day${left.remaining === 1 ? "" : "s"} left this year` : undefined}
        />
        {left && asking > left.remaining ? (
          <Alert tone="warning" title={`That's ${asking} days and you have ${left.remaining} left. Ask HR about unpaid leave.`} />
        ) : null}
        <Textarea label="Note (optional)" placeholder="e.g. Family wedding out of town" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        {error ? <Alert tone="error" title={error} /> : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void send()} disabled={busy}>
          {busy ? "Sending…" : "Send request"}
        </Button>
      </div>
    </Dialog>
  );
}
