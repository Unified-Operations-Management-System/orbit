"use client";

import { useEffect, useMemo, useState } from "react";
import { Alert, Button, EmptyState, Panel, Select, stickyHeadCell } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, type Shift, type ShiftSwap, type SwapStatus } from "../api";
import { formatDay, formatStamp, formatTime } from "../format";
import { CorrectionStatusLabel } from "./correction-status";
import { SwapDialog } from "./swap-dialog";

const statuses: SwapStatus[] = ["Pending", "Approved", "Rejected", "Withdrawn"];
type StatusFilter = SwapStatus | "All";

const when = (sh: Shift) => `${formatDay(sh.startsAt)}, ${formatTime(sh.startsAt)} – ${formatTime(sh.endsAt)}`;

// SCRUM-15 shift swaps. Employees see their upcoming shifts, ask a teammate to cover one and
// follow their requests; supervisors and the owner approve or reject them. Approving moves
// the shift to the teammate, who sees it as picked up.
export function SwapsView() {
  const { role } = useRole();
  const canReview = role === "owner" || role === "supervisor" || role === "hr-admin";
  const [status, setStatus] = useState<StatusFilter>(canReview ? "Pending" : "All");
  const [swaps, setSwaps] = useState<ShiftSwap[]>([]);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const [covering, setCovering] = useState<Shift>();
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!role) return;
    let live = true;
    const headers = authHeaders(role);
    void Promise.all([
      browserApi.GET("/hr/shift-swaps", { headers, params: { query: status === "All" ? {} : { status } } }),
      canReview ? Promise.resolve(null) : browserApi.GET("/hr/shifts", { headers }),
    ]).then(([list, sched]) => {
      if (!live) return;
      setLoading(false);
      const error = list.error ?? sched?.error;
      if (error) return setLoadError(problemMessage(error));
      setLoadError(undefined);
      setSwaps(list.data ?? []);
      if (sched?.data) setShifts(sched.data.shifts);
    });
    return () => {
      live = false;
    };
  }, [role, status, reload, canReview]);

  const pendingFor = useMemo(() => new Set(swaps.filter((w) => w.status === "Pending").map((w) => w.shift.id)), [swaps]);
  const upcoming = shifts.filter((s) => new Date(s.startsAt) > new Date()).sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  const act = async (w: ShiftSwap, action: "approve" | "reject" | "withdraw") => {
    if (!role) return;
    setBusyId(w.id);
    const init = { headers: authHeaders(role), params: { path: { swapId: w.id } } };
    const { data, error } =
      action === "approve"
        ? await browserApi.POST("/hr/shift-swaps/{swapId}/approve", init)
        : action === "reject"
          ? await browserApi.POST("/hr/shift-swaps/{swapId}/reject", init)
          : await browserApi.POST("/hr/shift-swaps/{swapId}/withdraw", init);
    setBusyId(undefined);
    if (error) {
      setNotice(undefined);
      return setActionError(problemMessage(error));
    }
    setActionError(undefined);
    setSwaps((all) => all.map((x) => (x.id === data.id ? data : x)));
    setNotice(
      action === "withdraw"
        ? `Withdrew your request for ${formatDay(w.shift.startsAt)}.`
        : action === "approve"
          ? `${w.toName} now works ${when(w.shift)}.`
          : `Rejected. ${w.fromName} keeps the ${formatDay(w.shift.startsAt)} shift.`,
    );
  };

  const asked = (message: string) => {
    setCovering(undefined);
    setActionError(undefined);
    setNotice(message);
    setReload((n) => n + 1);
  };

  return (
    <Panel
      title={canReview ? "Shift swaps" : "My shifts"}
      className="flex-1"
      filters={
        canReview ? (
          <div className="mb-3 grid items-start gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Select
              label="Status"
              value={status}
              onChange={(v) => setStatus(v as StatusFilter)}
              options={[...statuses.map((s) => ({ value: s, label: s })), { value: "All", label: "All swaps" }]}
            />
          </div>
        ) : (
          <p className="text-muted">Can&apos;t make a shift? Ask someone on your team to cover it. Your supervisor approves the swap.</p>
        )
      }
    >
      {notice ? (
        <div className="mb-3">
          <Alert tone="success" title={notice} />
        </div>
      ) : null}
      {actionError ? (
        <div className="mb-3">
          <Alert tone="error" title={actionError} />
        </div>
      ) : null}
      {loadError ? (
        <Alert tone="error" title={`Couldn't load shift swaps: ${loadError}`} />
      ) : loading ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <>
          {!canReview ? (
            <section className="mb-6">
              <h3 className="mb-2 text-lg font-bold">Upcoming shifts</h3>
              {upcoming.length === 0 ? (
                <p className="text-muted">No published shifts in the next two weeks.</p>
              ) : (
                <ul>
                  {upcoming.map((s) => (
                    <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-line py-3">
                      <div>
                        <span className="block font-bold">{when(s)}</span>
                        <span className="text-sm text-muted">
                          {s.station}
                          {s.changeNote ? ` · ${s.changeNote}` : ""}
                        </span>
                      </div>
                      {pendingFor.has(s.id) ? (
                        <span className="text-sm font-bold text-muted">Swap waiting for review</span>
                      ) : (
                        <Button variant="secondary" onClick={() => setCovering(s)}>
                          Ask someone to cover
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <h3 className="mb-2 mt-6 text-lg font-bold">My swap requests</h3>
            </section>
          ) : null}

          {swaps.length === 0 ? (
            <EmptyState
              area="hr"
              title={canReview && status === "Pending" ? "No swaps waiting for review" : "No shift swaps"}
              body={canReview ? "When someone asks a teammate to cover a shift, it shows up here." : "Requests you send show up here with their status."}
            />
          ) : (
            <table className="w-full text-left">
              <thead>
                <tr className="text-xs uppercase tracking-[0.12em] text-muted">
                  <th className={`py-2 font-bold ${stickyHeadCell}`}>Shift</th>
                  <th className={`py-2 font-bold ${stickyHeadCell}`}>From → to</th>
                  <th className={`py-2 font-bold ${stickyHeadCell}`}>Note</th>
                  <th className={`py-2 font-bold ${stickyHeadCell}`}>Status</th>
                  <th className={`py-2 ${stickyHeadCell}`} />
                </tr>
              </thead>
              <tbody>
                {swaps.map((w) => (
                  <tr key={w.id} className="border-t border-line align-top">
                    <td className="whitespace-nowrap py-3 pr-4">
                      <span className="block font-bold">{when(w.shift)}</span>
                      <span className="text-sm text-muted">
                        {w.shift.station} · asked {formatStamp(w.submittedAt)}
                      </span>
                    </td>
                    <td className="py-3 pr-4">
                      {w.fromName} → <span className="font-bold">{w.toName}</span>
                    </td>
                    <td className="max-w-xs py-3 pr-4">
                      <span className="line-clamp-2">{w.note || <span className="text-muted">No note</span>}</span>
                    </td>
                    <td className="py-3 pr-4">
                      <CorrectionStatusLabel status={w.status} />
                    </td>
                    <td className="whitespace-nowrap py-3 text-right">
                      {w.status !== "Pending" ? null : canReview ? (
                        <div className="flex justify-end gap-2">
                          <Button variant="ghost" disabled={busyId === w.id} onClick={() => void act(w, "reject")}>
                            Reject
                          </Button>
                          <Button disabled={busyId === w.id} onClick={() => void act(w, "approve")}>
                            Approve
                          </Button>
                        </div>
                      ) : (
                        <Button variant="secondary" disabled={busyId === w.id} onClick={() => void act(w, "withdraw")}>
                          Withdraw
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {covering ? <SwapDialog shift={covering} onDone={asked} onClose={() => setCovering(undefined)} /> : null}
    </Panel>
  );
}
