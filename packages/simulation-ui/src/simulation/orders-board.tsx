"use client";

import {
  preferRunKpis,
  preferUtilization,
  type FactoryResults,
  type OrderStatus,
  type RunSummaryPayload,
} from "@orbit/sim-view";

export interface ResultsBoardProps {
  results: FactoryResults;
  /** Trailing backend KPI summary (U8); absent for demo and pre-U8 streams. */
  summary?: RunSummaryPayload | null;
}

const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  pending: "Pending",
  open: "Open",
  completed: "Completed",
  "completed-late": "Completed late",
  cancelled: "Cancelled",
};

function formatDay(day: number | undefined): string {
  return day === undefined ? "—" : `${day}`;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function SectionHeading({
  children,
  detail,
  id,
}: {
  children: string;
  detail?: string;
  id: string;
}) {
  return (
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
      <h3
        id={id}
        className="text-sm font-semibold text-[var(--sim-text-primary)]"
      >
        {children}
      </h3>
      {detail && (
        <p className="text-[11px] text-[var(--sim-text-muted)]">{detail}</p>
      )}
    </div>
  );
}

function EmptyNote({ children }: { children: string }) {
  return (
    <p className="rounded-lg border border-dashed border-[var(--sim-panel-border)] px-3 py-2 text-xs text-[var(--sim-text-muted)]">
      {children}
    </p>
  );
}

function OrdersTable({ results }: { results: FactoryResults }) {
  if (results.orders.length === 0) {
    return <EmptyNote>No orders were released in this run.</EmptyNote>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[36rem] border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-[var(--sim-panel-border)] text-[10px] uppercase tracking-wide text-[var(--sim-text-muted)]">
            <th scope="col" className="px-2 py-1.5 font-semibold">Order</th>
            <th scope="col" className="px-2 py-1.5 font-semibold">Item</th>
            <th scope="col" className="px-2 py-1.5 text-right font-semibold">Qty</th>
            <th scope="col" className="px-2 py-1.5 text-right font-semibold">Released</th>
            <th scope="col" className="px-2 py-1.5 text-right font-semibold">Due</th>
            <th scope="col" className="px-2 py-1.5 font-semibold">Status</th>
            <th scope="col" className="px-2 py-1.5 text-right font-semibold">Fulfilled</th>
          </tr>
        </thead>
        <tbody>
          {results.orders.map((order) => (
            <tr
              key={order.id}
              className="border-b border-[var(--sim-panel-border-soft)] text-[var(--sim-text-secondary)] last:border-b-0"
            >
              <th scope="row" className="px-2 py-1.5 font-mono font-medium text-[var(--sim-text-primary)]">
                {order.id}
              </th>
              <td className="px-2 py-1.5">{order.item || "—"}</td>
              <td className="px-2 py-1.5 text-right font-mono">{order.quantity}</td>
              <td className="px-2 py-1.5 text-right font-mono">{formatDay(order.releaseDay)}</td>
              <td className="px-2 py-1.5 text-right font-mono">{formatDay(order.dueDay)}</td>
              <td className="px-2 py-1.5">
                <span className="inline-flex items-center gap-1.5">
                  {ORDER_STATUS_LABELS[order.status]}
                  {order.late && (
                    <span className="rounded-full border border-[var(--sim-status-warning-border)] bg-[var(--sim-status-warning-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--sim-status-warning-text)]">
                      Late
                    </span>
                  )}
                </span>
              </td>
              <td className="px-2 py-1.5 text-right font-mono">
                {order.fulfilledQuantity}/{order.quantity}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ResultsBoard({ results, summary }: ResultsBoardProps) {
  const { orderTotals, scrap, stockOuts, pushProduction } = results;
  const kpis = preferRunKpis(results, summary);
  const backend = kpis.source === "backend";
  const utilizationRows = preferUtilization(results, summary);
  return (
    <div className="space-y-6">
      <section aria-labelledby="results-orders-title">
        <SectionHeading
          id="results-orders-title"
          detail={`${kpis.ordersCompleted} completed · ${kpis.ordersLate} late · ${orderTotals.open} open · ${orderTotals.pending} pending · ${orderTotals.cancelled} cancelled${backend ? " · backend-computed" : ""}`}
        >
          Orders
        </SectionHeading>
        <OrdersTable results={results} />
        {pushProduction.length > 0 && (
          <p className="mt-2 text-xs text-[var(--sim-text-muted)]">
            Push production (separate from orders):{" "}
            {pushProduction
              .map(
                (entry) =>
                  `${entry.quantity} × ${entry.item} (${entry.jobs} job${entry.jobs === 1 ? "" : "s"})`,
              )
              .join(", ")}
          </p>
        )}
      </section>

      <section aria-labelledby="results-quality-title">
        <SectionHeading
          id="results-quality-title"
          detail={`${scrap.goodUnits} good · ${scrap.scrapUnits} scrap · ${formatPercent(scrap.yieldPercent)} yield`}
        >
          Scrap and yield
        </SectionHeading>
        {scrap.resources.length === 0 ? (
          <EmptyNote>No steps finished in this run.</EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[24rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--sim-panel-border)] text-[10px] uppercase tracking-wide text-[var(--sim-text-muted)]">
                  <th scope="col" className="px-2 py-1.5 font-semibold">Resource</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">Good</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">Scrap</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">Scrap %</th>
                </tr>
              </thead>
              <tbody>
                {scrap.resources.map((entry) => (
                  <tr
                    key={entry.resource}
                    className="border-b border-[var(--sim-panel-border-soft)] text-[var(--sim-text-secondary)] last:border-b-0"
                  >
                    <th scope="row" className="px-2 py-1.5 font-medium text-[var(--sim-text-primary)]">
                      {entry.resource}
                    </th>
                    <td className="px-2 py-1.5 text-right font-mono">{entry.good}</td>
                    <td className="px-2 py-1.5 text-right font-mono">{entry.scrap}</td>
                    <td className="px-2 py-1.5 text-right font-mono">
                      {formatPercent(entry.scrapPercent)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="results-utilization-title">
        <SectionHeading
          id="results-utilization-title"
          detail={
            backend
              ? "Backend-computed utilization/downtime; off-shift/idle are snapshot-sampled"
              : "Share of day-end snapshot days per status"
          }
        >
          Resource utilization
        </SectionHeading>
        {utilizationRows.length === 0 ? (
          <EmptyNote>
            No day snapshots in this run, so utilization cannot be sampled.
          </EmptyNote>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[28rem] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--sim-panel-border)] text-[10px] uppercase tracking-wide text-[var(--sim-text-muted)]">
                  <th scope="col" className="px-2 py-1.5 font-semibold">Resource</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">
                    {backend ? "Utilization" : "Busy"}
                  </th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">
                    {backend ? "Downtime" : "Down"}
                  </th>
                  {backend && (
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Jobs</th>
                  )}
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">Off shift</th>
                  <th scope="col" className="px-2 py-1.5 text-right font-semibold">Idle</th>
                </tr>
              </thead>
              <tbody>
                {utilizationRows.map((entry) => (
                  <tr
                    key={entry.resource}
                    className="border-b border-[var(--sim-panel-border-soft)] text-[var(--sim-text-secondary)] last:border-b-0"
                  >
                    <th scope="row" className="px-2 py-1.5 font-medium text-[var(--sim-text-primary)]">
                      {entry.resource}
                    </th>
                    <td className="px-2 py-1.5 text-right font-mono">
                      {formatPercent(entry.utilization * 100)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono">
                      {formatPercent(entry.downtimeFraction * 100)}
                    </td>
                    {backend && (
                      <td className="px-2 py-1.5 text-right font-mono">
                        {entry.jobsProcessed ?? "—"}
                      </td>
                    )}
                    <td className="px-2 py-1.5 text-right font-mono">
                      {entry.offShiftFraction === undefined
                        ? "—"
                        : formatPercent(entry.offShiftFraction * 100)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono">
                      {entry.idleFraction === undefined
                        ? "—"
                        : formatPercent(entry.idleFraction * 100)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-[11px] text-[var(--sim-text-muted)]">
          {backend
            ? "Utilization and downtime are backend-computed over the post-warmup window; off-shift/idle remain day-end snapshot sampling."
            : "Utilization is day-end snapshot sampling, not intraday busy time."}
        </p>
      </section>

      <section aria-labelledby="results-stockouts-title">
        <SectionHeading
          id="results-stockouts-title"
          detail={`${stockOuts.count} events · ${stockOuts.shortfall} units short`}
        >
          Stock-outs
        </SectionHeading>
        {stockOuts.buffers.length === 0 ? (
          <EmptyNote>No stock-outs in this run.</EmptyNote>
        ) : (
          <ul className="space-y-1 text-xs text-[var(--sim-text-secondary)]">
            {stockOuts.buffers.map((entry) => (
              <li
                key={`${entry.buffer}|${entry.item}`}
                className="flex flex-wrap items-baseline justify-between gap-2 border-b border-[var(--sim-panel-border-soft)] py-1 last:border-b-0"
              >
                <span className="font-mono text-[var(--sim-text-primary)]">
                  {entry.buffer} · {entry.item}
                </span>
                <span>
                  {entry.count} event{entry.count === 1 ? "" : "s"} ·{" "}
                  {entry.shortfall} short
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {backend && (
        <section aria-labelledby="results-backend-kpis-title">
          <SectionHeading
            id="results-backend-kpis-title"
            detail={`Window days ${kpis.windowStart ?? 0}–${kpis.windowEnd ?? 0} · mean WIP ${kpis.meanWip?.toFixed(1) ?? "—"} · ${kpis.stockoutEvents} stock-out event${kpis.stockoutEvents === 1 ? "" : "s"}`}
          >
            Backend-computed KPIs
          </SectionHeading>
          {kpis.products.length === 0 ? (
            <EmptyNote>No product KPIs in the backend summary.</EmptyNote>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[32rem] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--sim-panel-border)] text-[10px] uppercase tracking-wide text-[var(--sim-text-muted)]">
                    <th scope="col" className="px-2 py-1.5 font-semibold">Product</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Completed</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Throughput/tick</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Mean cycle</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">P95 cycle</th>
                  </tr>
                </thead>
                <tbody>
                  {kpis.products.map((entry) => (
                    <tr
                      key={entry.product}
                      className="border-b border-[var(--sim-panel-border-soft)] text-[var(--sim-text-secondary)] last:border-b-0"
                    >
                      <th scope="row" className="px-2 py-1.5 font-mono font-medium text-[var(--sim-text-primary)]">
                        {entry.product}
                      </th>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.completed}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.throughputPerTick.toFixed(2)}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.meanCycleTime.toFixed(1)}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.p95CycleTime.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <h4 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
            Buffer levels (whole window)
          </h4>
          {kpis.buffers.length === 0 ? (
            <EmptyNote>No buffer KPIs in the backend summary.</EmptyNote>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[24rem] border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--sim-panel-border)] text-[10px] uppercase tracking-wide text-[var(--sim-text-muted)]">
                    <th scope="col" className="px-2 py-1.5 font-semibold">Buffer</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Mean level</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Max level</th>
                    <th scope="col" className="px-2 py-1.5 text-right font-semibold">Mean wait</th>
                  </tr>
                </thead>
                <tbody>
                  {kpis.buffers.map((entry) => (
                    <tr
                      key={entry.buffer}
                      className="border-b border-[var(--sim-panel-border-soft)] text-[var(--sim-text-secondary)] last:border-b-0"
                    >
                      <th scope="row" className="px-2 py-1.5 font-mono font-medium text-[var(--sim-text-primary)]">
                        {entry.buffer}
                      </th>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.meanLevel.toFixed(1)}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.maxLevel}</td>
                      <td className="px-2 py-1.5 text-right font-mono">{entry.meanWait.toFixed(1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {backend && kpis.meta && (
        <footer className="border-t border-[var(--sim-panel-border-soft)] pt-2 text-[10px] text-[var(--sim-text-muted)]">
          <p className="break-words font-mono">
            seed {kpis.meta.seed} · horizon {kpis.meta.horizonDays}d · warmup{" "}
            {kpis.meta.warmupDays}d · {kpis.meta.eventsProcessed} events · model{" "}
            <span title={kpis.meta.modelHash}>{kpis.meta.modelHash.slice(0, 8)}</span>{" "}
            · scenario{" "}
            <span title={kpis.meta.scenarioHash}>{kpis.meta.scenarioHash.slice(0, 8)}</span>{" "}
            · {kpis.meta.libraryVersion}
          </p>
        </footer>
      )}
    </div>
  );
}
