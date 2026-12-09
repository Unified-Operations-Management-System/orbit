import { type PayStatement } from "../api";
import { formatDate, formatMoney, formatPeriod, roundHours } from "../format";

// One pay statement laid out like a printed stub (SCRUM-18): earnings, then deductions, then net.
export function PayStub({ stub }: { stub: PayStatement }) {
  const rate = stub.hourlyRateCents;
  const row = (label: string, value: string, strong = false) => (
    <div className={`flex justify-between py-1.5 ${strong ? "font-bold" : ""}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
  return (
    <div className="border border-line bg-paper p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-lg font-bold">{stub.memberName}</h3>
        <span className="text-sm text-muted">
          Pay period {formatPeriod(stub.periodStartsAt, stub.periodEndsAt)} · Paid {formatDate(stub.payDate)}
        </span>
      </div>
      <div className="text-xs font-bold uppercase tracking-[0.12em] text-muted">Earnings</div>
      {row(`Regular ${roundHours(stub.regularHours)} h × ${formatMoney(rate)}`, formatMoney(Math.round(stub.regularHours * rate)))}
      {stub.overtimeHours > 0
        ? row(`Overtime ${roundHours(stub.overtimeHours)} h × ${formatMoney(Math.round(rate * 1.5))}`, formatMoney(stub.grossCents - Math.round(stub.regularHours * rate)))
        : null}
      <div className="border-t border-line">{row("Gross pay", formatMoney(stub.grossCents), true)}</div>
      <div className="mt-3 text-xs font-bold uppercase tracking-[0.12em] text-muted">Deductions (estimated)</div>
      {row("CPP", formatMoney(stub.cppCents))}
      {row("EI", formatMoney(stub.eiCents))}
      {row("Income tax", formatMoney(stub.incomeTaxCents))}
      <div className="border-t border-line">{row("Total deductions", formatMoney(stub.deductionsCents), true)}</div>
      <div className="mt-2 flex justify-between border-t-[3px] border-ink pt-2 text-lg font-extrabold">
        <span>Net pay</span>
        <span className="tabular-nums">{formatMoney(stub.netCents)}</span>
      </div>
    </div>
  );
}
