"use client";

import {
  getWipAtDay,
  preferRunKpis,
  type FactoryResults,
  type RunSummaryPayload,
} from "@orbit/sim-view";

export interface ResultsStripProps {
  results: FactoryResults;
  /** Playback time in days; WIP is looked up at the current day-end snapshot. */
  currentTime: number;
  /** Trailing backend KPI summary (U8); absent for demo and pre-U8 streams. */
  summary?: RunSummaryPayload | null;
}

function formatPercent(value: number): string {
  return `${value.toFixed(1)}%`;
}

function formatCount(value: number): string {
  return `${value}`;
}

interface StripTileProps {
  label: string;
  value: string;
  scope: string;
  title?: string;
}

function StripTile({ label, value, scope, title }: StripTileProps) {
  return (
    <div
      title={title}
      className="flex min-w-0 flex-1 flex-col justify-center border-[var(--sim-panel-border-soft)] pr-3 last:border-r-0 sm:border-r"
    >
      <span className="truncate text-[10px] font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
        {label}
      </span>
      <span className="truncate text-sm font-semibold text-[var(--sim-text-primary)]">
        {value}
      </span>
      <span className="truncate text-[10px] text-[var(--sim-text-muted)]">
        {scope}
      </span>
    </div>
  );
}

/**
 * Level-1 results overview (KTD1): headline numbers visible in Running and
 * Viewing without opening the event log. Whole-run tiles are labelled as
 * such; WIP is the current day-end snapshot ("today") and shows an em dash
 * when the stream has no snapshots (demo) instead of a fabricated zero.
 *
 * Pure and read-only: every value comes from `deriveResults`, so the later
 * backend `run_summary` KPIs can replace tiles one by one without changing
 * this component's contract.
 */
export function ResultsStrip({
  results,
  currentTime,
  summary,
}: ResultsStripProps) {
  const wip = getWipAtDay(results.wipSeries, currentTime);
  const { orderTotals, scrap, stockOuts } = results;
  const kpis = preferRunKpis(results, summary);
  const backend = kpis.source === "backend";
  const warmupNote =
    results.warmupDays > 0
      ? `Run totals exclude ${results.warmupDays} warmup day${results.warmupDays === 1 ? "" : "s"}.`
      : "Run totals cover the whole run.";
  const provenanceNote = backend
    ? `Headline KPIs are backend-computed (post-warmup). ${warmupNote}`
    : warmupNote;

  return (
    <section
      aria-label="Run results overview"
      className="pointer-events-none absolute left-1/2 top-20 z-10 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2"
    >
      <div className="flex items-stretch gap-2 rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)]/95 px-3 py-2 text-[var(--sim-text-primary)] shadow-sm backdrop-blur-[1px]">
        <StripTile
          label="Orders"
          value={`${formatCount(kpis.ordersCompleted)} done · ${formatCount(kpis.ordersLate)} late`}
          scope={backend ? "backend-computed · run total" : "run total"}
          title={`${orderTotals.open} open, ${orderTotals.pending} pending, ${orderTotals.cancelled} cancelled`}
        />
        <StripTile
          label="Throughput"
          value={`${formatCount(scrap.goodUnits)} good units`}
          scope="run total"
        />
        <StripTile
          label="Scrap"
          value={formatPercent(scrap.scrapPercent)}
          scope="run total"
          title={`${scrap.scrapUnits} scrap of ${scrap.totalUnits} units`}
        />
        <StripTile
          label="Stock-outs"
          value={formatCount(kpis.stockoutEvents)}
          scope={
            backend
              ? `backend-computed · run total${stockOuts.shortfall > 0 ? ` · ${formatCount(stockOuts.shortfall)} short` : ""}`
              : stockOuts.shortfall > 0
                ? `run total · ${formatCount(stockOuts.shortfall)} short`
                : "run total"
          }
        />
        <StripTile
          label="WIP"
          value={wip === undefined ? "—" : formatCount(wip)}
          scope="today (day-end snapshot)"
          title={
            wip === undefined
              ? "No day snapshots in this run; WIP cannot be sampled."
              : undefined
          }
        />
        {backend && kpis.meanWip !== undefined && (
          <StripTile
            label="Mean WIP"
            value={kpis.meanWip.toFixed(1)}
            scope="backend-computed · run total"
            title="Mean jobs present across the backend KPI window."
          />
        )}
        <p className="hidden shrink-0 self-center text-[10px] text-[var(--sim-text-muted)] xl:block">
          {provenanceNote}
        </p>
      </div>
    </section>
  );
}
