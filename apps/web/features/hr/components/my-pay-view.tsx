"use client";

import { useEffect, useState } from "react";
import { Alert, EmptyState, Panel, Select, StatCard, stickyHeadCell } from "@/components/ui";
import { browserApi } from "@/lib/api/browser";
import { authHeaders, useRole } from "@/lib/role";
import { problemMessage, type PayStatement, type TaxSummary } from "../api";
import { formatDate, formatMoney, formatPeriod } from "../format";
import { PayStub } from "./pay-stub";

// My pay on the web: pay stubs from simulated payroll runs (SCRUM-18) and the year's
// totals in the same boxes as a T4 slip (SCRUM-19). Everyone sees only their own pay.
export function MyPayView() {
  const { role } = useRole();
  const [stubs, setStubs] = useState<PayStatement[]>();
  const [openId, setOpenId] = useState<string>();
  const [year, setYear] = useState(String(new Date().getFullYear()));
  const [tax, setTax] = useState<TaxSummary>();
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/hr/pay-statements", { headers: authHeaders(role) }).then(({ data, error }) => {
      if (!live) return;
      if (error) return setLoadError(problemMessage(error));
      setStubs(data);
      setOpenId((id) => id ?? data[0]?.id);
    });
    return () => {
      live = false;
    };
  }, [role]);

  useEffect(() => {
    if (!role) return;
    let live = true;
    void browserApi.GET("/hr/tax-summary", { headers: authHeaders(role), params: { query: { year: Number(year) } } }).then(({ data }) => {
      if (live) setTax(data);
    });
    return () => {
      live = false;
    };
  }, [role, year]);

  const years = [...new Set([new Date().getFullYear(), ...(stubs ?? []).map((s) => Number(s.payDate.slice(0, 4)))])].sort((a, b) => b - a);
  const open = stubs?.find((s) => s.id === openId);

  return (
    <Panel
      title="My pay"
      className="flex-1"
      filters={
        <div className="mb-4">
          <Alert tone="info" title="Pay here is simulated from your timecard. Deductions are estimates, not real payroll." />
        </div>
      }
    >
      {loadError ? (
        <Alert tone="error" title={`Couldn't load your pay: ${loadError}`} />
      ) : !stubs ? (
        <p className="text-muted">Loading…</p>
      ) : (
        <div className="grid gap-8 lg:grid-cols-2">
          <section>
            <h3 className="mb-3 text-lg font-bold">Pay stubs</h3>
            {stubs.length === 0 ? (
              <EmptyState area="hr" title="No pay stubs yet" body="A stub shows up here after payroll is run for a closed pay period." />
            ) : (
              <>
                <table className="mb-4 w-full text-left">
                  <thead>
                    <tr className="text-xs uppercase tracking-[0.12em] text-muted">
                      <th className={`py-2 font-bold ${stickyHeadCell}`}>Paid</th>
                      <th className={`py-2 font-bold ${stickyHeadCell}`}>Pay period</th>
                      <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Gross</th>
                      <th className={`py-2 text-right font-bold ${stickyHeadCell}`}>Net</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stubs.map((s) => (
                      <tr
                        key={s.id}
                        onClick={() => setOpenId(s.id)}
                        className={`cursor-pointer border-t border-line ${s.id === openId ? "bg-surface" : "hover:bg-surface"}`}
                      >
                        <td className="py-3 pr-4 font-medium">
                          <button type="button" className="font-medium underline-offset-4 hover:underline" onClick={() => setOpenId(s.id)}>
                            {formatDate(s.payDate)}
                          </button>
                        </td>
                        <td className="py-3 pr-4">{formatPeriod(s.periodStartsAt, s.periodEndsAt)}</td>
                        <td className="py-3 pr-4 text-right tabular-nums">{formatMoney(s.grossCents)}</td>
                        <td className="py-3 text-right font-bold tabular-nums">{formatMoney(s.netCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {open ? <PayStub stub={open} /> : null}
              </>
            )}
          </section>
          <section>
            <div className="mb-3 flex items-end justify-between gap-4">
              <h3 className="text-lg font-bold">Tax summary</h3>
              <div className="w-40">
                <Select label="Year" value={year} onChange={setYear} options={years.map((y) => ({ value: String(y), label: String(y) }))} />
              </div>
            </div>
            {tax ? (
              <>
                <p className="mb-4 text-muted">
                  {tax.statements} pay {tax.statements === 1 ? "stub" : "stubs"} in {tax.year}, laid out in the same boxes as a T4 slip.
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <StatCard label="Box 14 · Employment income" value={formatMoney(tax.employmentIncomeCents)} accent="blue" />
                  <StatCard label="Box 22 · Income tax" value={formatMoney(tax.incomeTaxCents)} accent="ink" />
                  <StatCard label="Box 16 · CPP" value={formatMoney(tax.cppCents)} accent="ink" />
                  <StatCard label="Box 18 · EI" value={formatMoney(tax.eiCents)} accent="ink" />
                  <StatCard label="Box 24 · EI insurable" value={formatMoney(tax.eiInsurableCents)} accent="ink" />
                  <StatCard label="Box 26 · CPP pensionable" value={formatMoney(tax.cppPensionableCents)} accent="ink" />
                </div>
              </>
            ) : (
              <p className="text-muted">Loading…</p>
            )}
          </section>
        </div>
      )}
    </Panel>
  );
}
