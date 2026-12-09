"use client";

import { useEffect, useState } from "react";
import { Alert, Button, Dialog, EmptyState, Input, Panel, StatCard, stickyHeadCell } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, type PayPeriod, type PayRate, type PayrollRun } from "../api";
import { formatDate, formatMoney, formatPeriod, formatStamp, roundHours } from "../format";
import { PayStub } from "./pay-stub";

// Simulated payroll for the owner (SCRUM-21): set hourly rates, run payroll for a closed pay
// period from the approved timecards, and look back at each run's pay stubs.
export function PayrollView() {
  const { role } = useRole();
  const [rates, setRates] = useState<PayRate[]>();
  const [runs, setRuns] = useState<PayrollRun[]>([]);
  const [periods, setPeriods] = useState<PayPeriod[]>([]);
  const [loadError, setLoadError] = useState<string>();
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string }>();
  const [editing, setEditing] = useState<PayRate>();
  const [openRun, setOpenRun] = useState<string>();
  const [openStub, setOpenStub] = useState<string>();
  const [busy, setBusy] = useState("");
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!role) return;
    let live = true;
    const headers = authHeaders(role);
    void Promise.all([
      browserApi.GET("/hr/pay-rates", { headers }),
      browserApi.GET("/hr/payroll-runs", { headers }),
      browserApi.GET("/hr/pay-periods", { headers }),
      browserApi.GET("/hr/employees", { headers, params: { query: { status: "Active" } } }),
    ]).then(([r, p, pp, e]) => {
      if (!live) return;
      const error = r.error ?? p.error;
      if (error) return setLoadError(problemMessage(error));
      // Active employees without a rate yet are listed too, so one can be set before payroll.
      const have = r.data ?? [];
      const unset = (e.data?.employees ?? [])
        .filter((m) => m.role !== "Owner" && !have.some((x) => x.memberId === m.id))
        .map((m) => ({ memberId: m.id, memberName: m.name, hourlyRateCents: 0, updatedAt: "" }));
      setRates([...have, ...unset].sort((a, b) => a.memberName.localeCompare(b.memberName)));
      setRuns(p.data ?? []);
      setPeriods((pp.data ?? []).filter((x) => x.status === "Closed").reverse());
      setOpenRun((id) => id ?? p.data?.[0]?.id);
    });
    return () => {
      live = false;
    };
  }, [role, version]);

  const run = async (period: PayPeriod) => {
    if (!role) return;
    setBusy(period.id);
    const { data, error } = await browserApi.POST("/hr/payroll-runs", { headers: authHeaders(role), body: { periodId: period.id } });
    setBusy("");
    if (error) return setNotice({ tone: "error", text: problemMessage(error) });
    setNotice({ tone: "success", text: `Payroll run for ${formatPeriod(period.startsAt, period.endsAt)}: ${data.statements.length} pay stubs, ${formatMoney(data.netCents)} net.` });
    setOpenRun(data.id);
    setOpenStub(undefined);
    setVersion((v) => v + 1);
  };

  const ranFor = (periodId: string) => runs.find((r) => r.periodId === periodId);
  const latest = runs[0];
  const shown = runs.find((r) => r.id === openRun);
  const stub = shown?.statements.find((s) => s.id === openStub);

  return (
    <Panel
      title="Payroll"
      className="flex-1"
      filters={
        <div className="mb-4 grid gap-4 sm:grid-cols-3">
          <StatCard label="Last run gross" value={latest ? formatMoney(latest.grossCents) : "—"} accent="blue" />
          <StatCard label="Last run deductions" value={latest ? formatMoney(latest.deductionsCents) : "—"} accent="ink" />
          <StatCard label="Last run net" value={latest ? formatMoney(latest.netCents) : "—"} accent="yellow" />
        </div>
      }
    >
      {notice ? (
        <div className="mb-4">
          <Alert tone={notice.tone} title={notice.text} />
        </div>
      ) : null}
      {loadError ? (
        <Alert tone="error" title={`Couldn't load payroll: ${loadError}`} />
      ) : !rates ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <div className="grid gap-8 xl:grid-cols-2">
          <section>
            <h3 className="mb-3 text-lg font-bold">Pay periods ready to pay</h3>
            {periods.length === 0 ? (
              <EmptyState area="hr" title="No closed pay periods" body="A pay period can be paid once it closes." />
            ) : (
              <table className="mb-8 w-full text-left">
                <thead>
                  <tr className="text-xs uppercase tracking-[0.12em] text-muted">
                    <th className={`py-2 font-bold ${stickyHeadCell}`}>Pay period</th>
                    <th className={`py-2 font-bold ${stickyHeadCell}`}>Pay date</th>
                    <th className={`py-2 ${stickyHeadCell}`} />
                  </tr>
                </thead>
                <tbody>
                  {periods.map((p) => {
                    const done = ranFor(p.id);
                    return (
                      <tr key={p.id} className="border-t border-line">
                        <td className="py-3 pr-4 font-medium">{formatPeriod(p.startsAt, p.endsAt)}</td>
                        <td className="py-3 pr-4">{formatDate(p.payDate)}</td>
                        <td className="py-2 text-right">
                          {done ? (
                            <Button variant="secondary" onClick={() => setOpenRun(done.id)}>
                              View run
                            </Button>
                          ) : (
                            <Button disabled={busy === p.id} onClick={() => void run(p)}>
                              {busy === p.id ? "Running…" : "Run payroll"}
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}

            <h3 className="mb-3 text-lg font-bold">Hourly rates</h3>
            <table className="w-full text-left">
              <thead>
                <tr className="text-xs uppercase tracking-[0.12em] text-muted">
                  <th className={`py-2 font-bold ${stickyHeadCell}`}>Employee</th>
                  <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Rate</th>
                  <th className={`py-2 ${stickyHeadCell}`} />
                </tr>
              </thead>
              <tbody>
                {rates.map((r) => (
                  <tr key={r.memberId} className="border-t border-line">
                    <td className="py-3 pr-4 font-medium">{r.memberName}</td>
                    <td className="py-3 pr-4 text-right tabular-nums">
                      {r.hourlyRateCents ? `${formatMoney(r.hourlyRateCents)}/h` : <span className="font-bold text-red">Not set</span>}
                    </td>
                    <td className="py-2 text-right">
                      <Button variant={r.hourlyRateCents ? "secondary" : "primary"} onClick={() => setEditing(r)}>
                        {r.hourlyRateCents ? "Change" : "Set rate"}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          <section>
            <h3 className="mb-3 text-lg font-bold">{shown ? `Run for ${formatPeriod(shown.periodStartsAt, shown.periodEndsAt)}` : "Payroll runs"}</h3>
            {!shown ? (
              <EmptyState area="hr" title="No payroll runs yet" body="Run payroll for a closed pay period to create pay stubs." />
            ) : (
              <>
                <p className="mb-3 text-muted">
                  Run by {shown.runByName} on {formatStamp(shown.runAt)}. Paid {formatDate(shown.payDate)}.
                </p>
                <table className="mb-4 w-full text-left">
                  <thead>
                    <tr className="text-xs uppercase tracking-[0.12em] text-muted">
                      <th className={`py-2 font-bold ${stickyHeadCell}`}>Employee</th>
                      <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Hours</th>
                      <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Gross</th>
                      <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.statements.map((s) => (
                      <tr key={s.id} className={`border-t border-line ${s.id === openStub ? "bg-surface" : ""}`}>
                        <td className="py-3 pr-4">
                          <button type="button" className="font-medium underline underline-offset-4" onClick={() => setOpenStub(s.id === openStub ? undefined : s.id)}>
                            {s.memberName}
                          </button>
                        </td>
                        <td className="py-3 pr-4 text-right tabular-nums">
                          {roundHours(s.regularHours + s.overtimeHours)}
                          {s.overtimeHours > 0 ? <span className="text-muted"> ({roundHours(s.overtimeHours)} OT)</span> : null}
                        </td>
                        <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(s.grossCents)}</td>
                        <td className="py-3 text-right font-bold tabular-nums">{formatMoney(s.netCents)}</td>
                      </tr>
                    ))}
                    <tr className="border-t-[3px] border-ink font-bold">
                      <td className="py-3 pr-4">Total</td>
                      <td />
                      <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(shown.grossCents)}</td>
                      <td className="py-3 text-right tabular-nums">{formatMoney(shown.netCents)}</td>
                    </tr>
                  </tbody>
                </table>
                {stub ? <PayStub stub={stub} /> : <p className="text-muted">Pick an employee to see their pay stub.</p>}
              </>
            )}
          </section>
        </div>
      )}

      {editing ? (
        <RateDialog
          rate={editing}
          onClose={() => setEditing(undefined)}
          onDone={(r) => {
            setEditing(undefined);
            setNotice({ tone: "success", text: `${r.memberName} now earns ${formatMoney(r.hourlyRateCents)} an hour.` });
            setVersion((v) => v + 1);
          }}
        />
      ) : null}
    </Panel>
  );
}

function RateDialog({ rate, onClose, onDone }: { rate: PayRate; onClose: () => void; onDone: (r: PayRate) => void }) {
  const { role } = useRole();
  const [value, setValue] = useState(rate.hourlyRateCents ? (rate.hourlyRateCents / 100).toFixed(2) : "");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const cents = Math.round(Number(value) * 100);
    if (!Number.isFinite(cents) || cents <= 0) return setError("Enter an hourly rate above $0.");
    if (!role) return;
    setSaving(true);
    const { data, error: problem } = await browserApi.PUT("/hr/pay-rates/{memberId}", {
      headers: authHeaders(role),
      params: { path: { memberId: rate.memberId } },
      body: { hourlyRateCents: cents },
    });
    setSaving(false);
    if (problem) return setError(problemMessage(problem));
    onDone(data);
  };

  return (
    <Dialog open onClose={onClose} title={`Hourly rate for ${rate.memberName}`}>
      <div className="flex flex-col gap-4">
        <Input
          label="Dollars per hour"
          inputMode="decimal"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setError(undefined);
          }}
          error={error}
          hint="Used the next time payroll is run. Runs already done keep the old rate."
        />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={saving} onClick={() => void save()}>
            {saving ? "Saving…" : "Save rate"}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
