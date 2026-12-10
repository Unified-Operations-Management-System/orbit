"use client";

import { useEffect, useMemo, useState } from "react";
import { Alert, Button, EmptyState, Panel, SearchInput, Select, stickyHeadCell } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, timeOffStatuses, type LeaveBalance, type TimeOff, type TimeOffStatus } from "../api";
import { daysBetween, formatDays, formatStamp } from "../format";
import { CorrectionStatusLabel } from "./correction-status";
import { TimeOffDialog } from "./time-off-dialog";

type StatusFilter = TimeOffStatus | "All";

// SCRUM-16: employees ask for time off and can withdraw it while it's pending; supervisors
// and the owner approve or reject their team's requests. The API scopes the list and enforces
// who may do what; approved days then show on the schedule and block new shifts.
export function TimeOffView() {
  const { role } = useRole();
  const canReview = role === "owner" || role === "supervisor" || role === "hr-admin";
  const [status, setStatus] = useState<StatusFilter>(canReview ? "Pending" : "All");
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<TimeOff[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busyId, setBusyId] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [reload, setReload] = useState(0);
  const [balances, setBalances] = useState<LeaveBalance[]>([]);
  const [year, setYear] = useState<number>();

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi
      .GET("/hr/time-off", { headers: authHeaders(role), params: { query: status === "All" ? {} : { status } } })
      .then(({ data, error }) => {
        if (!live) return;
        setLoading(false);
        if (error) return setLoadError(problemMessage(error));
        setLoadError(undefined);
        setItems(data);
      });
    return () => {
      live = false;
    };
  }, [role, status, reload]);

  // SCRUM-20: employees see what they have left this year; it changes as they ask.
  useEffect(() => {
    if (!role || canReview) return;
    let live = true;
    void browserApi.GET("/hr/time-off/balance", { headers: authHeaders(role) }).then(({ data }) => {
      if (live && data) {
        setBalances(data.balances);
        setYear(data.year);
      }
    });
    return () => {
      live = false;
    };
  }, [role, canReview, reload]);

  // Newest first for employees; reviewers see what starts soonest at the top.
  const visible = useMemo(() => {
    const shown = items.filter(
      (t) => (status === "All" || t.status === status) && (!query || t.memberName.toLowerCase().includes(query.toLowerCase())),
    );
    return canReview
      ? shown.sort((a, b) => a.startsAt.localeCompare(b.startsAt))
      : shown.sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }, [items, status, query, canReview]);
  const pending = items.filter((t) => t.status === "Pending").length;

  const act = async (t: TimeOff, action: "approve" | "reject" | "withdraw") => {
    if (!role) return;
    setBusyId(t.id);
    const init = { headers: authHeaders(role), params: { path: { timeOffId: t.id } } };
    const { data, error } =
      action === "approve"
        ? await browserApi.POST("/hr/time-off/{timeOffId}/approve", init)
        : action === "reject"
          ? await browserApi.POST("/hr/time-off/{timeOffId}/reject", init)
          : await browserApi.POST("/hr/time-off/{timeOffId}/withdraw", init);
    setBusyId(undefined);
    if (error) {
      setNotice(undefined);
      return setActionError(problemMessage(error));
    }
    setItems((all) => all.map((x) => (x.id === data.id ? { ...x, ...data } : x)));
    setActionError(undefined);
    if (action === "withdraw") setReload((n) => n + 1); // the days go back into the balance
    const days = formatDays(t.startsAt, t.endsAt);
    setNotice(
      action === "withdraw"
        ? `Withdrew your request for ${days}.`
        : `${action === "approve" ? "Approved" : "Rejected"} ${t.memberName}'s ${t.kind.toLowerCase()} for ${days}.`,
    );
  };

  const asked = (message: string) => {
    setAsking(false);
    setActionError(undefined);
    setNotice(message);
    setReload((n) => n + 1);
  };

  return (
    <Panel
      title={canReview ? "Time-off requests" : "My time off"}
      className="flex-1"
      actions={canReview ? undefined : <Button onClick={() => setAsking(true)}>Ask for time off</Button>}
      filters={
        <>
          <div className="mb-3 grid items-start gap-4 md:grid-cols-2 lg:grid-cols-4">
            {canReview ? <SearchInput value={query} onChange={setQuery} label="Employee" showLabel placeholder="Search by name" /> : null}
            <Select
              label="Status"
              value={status}
              onChange={(v) => setStatus(v as StatusFilter)}
              options={[...timeOffStatuses.map((s) => ({ value: s, label: s })), { value: "All", label: "All requests" }]}
            />
          </div>
          <p className="text-muted">
            {status === "Pending" ? `${pending} waiting for review` : `Showing ${visible.length} request${visible.length === 1 ? "" : "s"}`}
          </p>
        </>
      }
    >
      {balances.length ? (
        <div className="mb-4 grid gap-3 md:grid-cols-3">
          {balances.map((b) => (
            <div key={b.kind} className="border border-line p-3">
              <p className="text-xs font-bold uppercase tracking-[0.12em] text-muted">
                {b.kind} {year}
              </p>
              <p className="mt-1 text-2xl font-bold">
                {b.remaining} <span className="text-base font-medium text-muted">of {b.allowed} days left</span>
              </p>
              <p className="text-sm text-muted">
                {b.used} used{b.pending ? ` · ${b.pending} waiting for review` : ""}
              </p>
            </div>
          ))}
        </div>
      ) : null}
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
        <Alert tone="error" title={`Couldn't load time off: ${loadError}`} />
      ) : loading ? (
        <p className="text-muted">Loading…</p>
      ) : visible.length === 0 ? (
        <EmptyState
          area="hr"
          title={!canReview ? "No time-off requests" : status === "Pending" ? "Nothing waiting for review" : "No matching requests"}
          body={
            !canReview
              ? "Ask for vacation, sick or personal days here or in the mobile app. Your supervisor approves them."
              : status === "Pending"
                ? "New time-off requests from your team show up here."
                : "Try a different status or name."
          }
        />
      ) : (
        <table className="w-full text-left">
          <thead>
            <tr className="text-xs uppercase tracking-[0.12em] text-muted">
              {canReview ? <th className={`py-2 font-bold ${stickyHeadCell}`}>Employee</th> : null}
              <th className={`py-2 font-bold ${stickyHeadCell}`}>Days</th>
              <th className={`py-2 font-bold ${stickyHeadCell}`}>Kind</th>
              <th className={`py-2 font-bold ${stickyHeadCell}`}>Note</th>
              {canReview ? <th className={`py-2 font-bold ${stickyHeadCell}`}>Shifts</th> : null}
              <th className={`py-2 font-bold ${stickyHeadCell}`}>Status</th>
              <th className={`py-2 ${stickyHeadCell}`} />
            </tr>
          </thead>
          <tbody>
            {visible.map((t) => {
              const n = daysBetween(t.startsAt, t.endsAt);
              return (
                <tr key={t.id} className="border-t border-line align-top">
                  {canReview ? <td className="py-3 pr-4 font-medium">{t.memberName}</td> : null}
                  <td className="whitespace-nowrap py-3 pr-4">
                    <span className="block font-bold">{formatDays(t.startsAt, t.endsAt)}</span>
                    <span className="text-sm text-muted">
                      {n} day{n === 1 ? "" : "s"} · asked {formatStamp(t.submittedAt)}
                    </span>
                  </td>
                  <td className="py-3 pr-4">{t.kind}</td>
                  <td className="max-w-xs py-3 pr-4">
                    <span className="line-clamp-2">{t.note || <span className="text-muted">No note</span>}</span>
                  </td>
                  {canReview ? (
                    <td className="py-3 pr-4">
                      {/* Approving doesn't move shifts; the supervisor reassigns them on the schedule. */}
                      {t.shiftsAffected ? (
                        <span className="font-bold text-red">
                          {t.shiftsAffected} scheduled shift{t.shiftsAffected === 1 ? "" : "s"}
                        </span>
                      ) : (
                        <span className="text-muted">None</span>
                      )}
                    </td>
                  ) : null}
                  <td className="py-3 pr-4">
                    <CorrectionStatusLabel status={t.status} />
                  </td>
                  <td className="whitespace-nowrap py-3 text-right">
                    {t.status !== "Pending" ? null : canReview ? (
                      <div className="flex justify-end gap-2">
                        <Button variant="ghost" disabled={busyId === t.id} onClick={() => void act(t, "reject")}>
                          Reject
                        </Button>
                        <Button disabled={busyId === t.id} onClick={() => void act(t, "approve")}>
                          Approve
                        </Button>
                      </div>
                    ) : (
                      <Button variant="secondary" disabled={busyId === t.id} onClick={() => void act(t, "withdraw")}>
                        Withdraw
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {asking ? <TimeOffDialog balances={balances} year={year} onDone={asked} onClose={() => setAsking(false)} /> : null}
    </Panel>
  );
}
