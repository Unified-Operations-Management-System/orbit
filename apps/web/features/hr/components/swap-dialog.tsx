"use client";

import { useEffect, useState } from "react";
import { Alert, Button, Dialog, RadioGroup, Textarea } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, type Shift, type SwapCandidate } from "../api";
import { formatDay, formatTime } from "../format";

// Ask a teammate to cover a shift (SCRUM-15). The API lists who is free; people who already
// work then, are off or aren't available show with the reason, so the employee knows why.
export function SwapDialog({ shift, onDone, onClose }: { shift: Shift; onDone: (message: string) => void; onClose: () => void }) {
  const { role } = useRole();
  const [candidates, setCandidates] = useState<SwapCandidate[]>();
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi
      .GET("/hr/shifts/{shiftId}/swap-candidates", { headers: authHeaders(role), params: { path: { shiftId: shift.id } } })
      .then(({ data, error }) => {
        if (!live) return;
        if (error) return setError(problemMessage(error));
        setCandidates(data);
        const first = data.find((c) => c.free);
        if (first) setTo(first.memberId);
      });
    return () => {
      live = false;
    };
  }, [role, shift.id]);

  const free = candidates?.filter((c) => c.free) ?? [];
  const taken = candidates?.filter((c) => !c.free) ?? [];

  const send = async () => {
    if (!role || !to) return;
    setBusy(true);
    const { data, error } = await browserApi.POST("/hr/shift-swaps", {
      headers: authHeaders(role),
      body: { shiftId: shift.id, toMemberId: to, note: note.trim() },
    });
    setBusy(false);
    if (error) return setError(problemMessage(error));
    onDone(`Asked to hand your ${formatDay(shift.startsAt)} shift to ${data.toName}. Your supervisor will review it.`);
  };

  return (
    <Dialog open onClose={onClose} title="Ask someone to cover">
      <div className="mb-4 flex flex-col gap-4">
        <p>
          <span className="font-bold">{formatDay(shift.startsAt)}</span>, {formatTime(shift.startsAt)} – {formatTime(shift.endsAt)} · {shift.station}
        </p>
        {!candidates && !error ? <p className="text-muted">Checking who is free…</p> : null}
        {candidates && free.length === 0 ? <Alert tone="warning" title="Nobody on your team is free for this shift." /> : null}
        {free.length ? (
          <RadioGroup label="Hand it to" value={to} onChange={setTo} options={free.map((c) => ({ value: c.memberId, label: c.name }))} />
        ) : null}
        {taken.length ? (
          <div>
            <p className="mb-1 text-xs font-bold uppercase tracking-[0.12em] text-muted">Can&apos;t take it</p>
            <ul className="text-sm text-muted">
              {taken.map((c) => (
                <li key={c.memberId}>{c.reason}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {free.length ? (
          <Textarea label="Note (optional)" placeholder="e.g. I have an exam that afternoon" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        ) : null}
        {error ? <Alert tone="error" title={error} /> : null}
      </div>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void send()} disabled={busy || !to}>
          {busy ? "Sending…" : "Send request"}
        </Button>
      </div>
    </Dialog>
  );
}
