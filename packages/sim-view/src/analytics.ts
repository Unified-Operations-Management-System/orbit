import { buildDayIndex } from "./daily-state";
import type {
  DaySnapshotStatus,
  RunSummaryBuffer,
  RunSummaryMeta,
  RunSummaryPayload,
  RunSummaryProduct,
  RunSummaryResource,
  SimulationEvent,
} from "./run-events";
import type { SimulationSchedule } from "./simulation-model";

/**
 * Pure, client-side results analytics derived from the validated run stream
 * (`events` + `day_snapshot` records). No React/DOM and no fetching: every
 * export takes plain data and returns plain data.
 *
 * Two families of data live here:
 *
 * - Event-derived counters (orders, push production, scrap/yield, stock-outs,
 *   throughput) come from the event log. The wire has no partial fulfilment
 *   record, so `fulfilledQuantity` is the `order_completed.quantity` value
 *   (normally the full ordered quantity) or 0 before completion; a cancelled
 *   or still-open order therefore reports 0 fulfilled even if the wire later
 *   grows partial events.
 * - Snapshot-derived state (utilization fractions, WIP series) comes from
 *   `day_snapshot` records only, matching the day-index purity contract in
 *   `daily-state.ts`. Streams without snapshots (demo runs) yield empty
 *   snapshot-derived series rather than fabricated zeroes.
 *
 * Warmup window: when `window.warmupDays` is set, events and snapshots with
 * `time < warmupDays` are excluded from aggregates. Order rows stay visible
 * when they are still open at the end of the run (backlog matters) and when
 * they resolve inside the window; orders resolved before the window are
 * dropped. Lifecycle identity (item/quantity/release day) is read from the
 * full stream so a row that resolves inside the window is never misreported
 * as pending.
 *
 * The derivation functions are exported separately as well as composed in
 * {@link deriveResults}. That is deliberate: backend run_summary KPIs
 * (U8/U9) can later override individual tiles while the client keeps the
 * per-day series, and each derivation stays independently testable.
 */

export interface ResultsWindow {
  /** Days below this cut are excluded from aggregates (default 0 = all). */
  warmupDays?: number;
}

export type OrderStatus =
  | "pending"
  | "open"
  | "completed"
  | "completed-late"
  | "cancelled";

export interface OrderBoardRow {
  id: string;
  item: string;
  /** Ordered quantity (released quantity when the stream has it). */
  quantity: number;
  /** Day the order was released, floored from `order_released.time`. */
  releaseDay?: number;
  dueDay?: number;
  status: OrderStatus;
  /** Completed quantity; 0 until the order completes (see module note). */
  fulfilledQuantity: number;
  /** Day the order completed, floored from `order_completed.time`. */
  completedDay?: number;
  /** `order_completed.late` is authoritative. */
  late: boolean;
  /**
   * Cross-check only: completion day is past the scheduled due day. Kept
   * separate from `late` because the event's late flag wins.
   */
  dueDayLate: boolean;
  /** True when a schedule order backs this row. */
  scheduled: boolean;
}

export interface OrderTotals {
  completed: number;
  late: number;
  open: number;
  pending: number;
  cancelled: number;
}

export interface OrderBoard {
  rows: OrderBoardRow[];
  totals: OrderTotals;
}

export interface PushProductionTotal {
  /** Item parsed from the `push-<item>` order id. */
  item: string;
  jobs: number;
  quantity: number;
}

export interface ResourceScrap {
  /** Resource reference exactly as emitted on the wire. */
  resource: string;
  good: number;
  scrap: number;
  scrapPercent: number;
}

export interface ScrapYieldTotals {
  goodUnits: number;
  scrapUnits: number;
  totalUnits: number;
  /** Scrap share of step output, 0..100. */
  scrapPercent: number;
  /** Good share of step output, 0..100. */
  yieldPercent: number;
  resources: ResourceScrap[];
}

export interface StockOutBuffer {
  buffer: string;
  item: string;
  count: number;
  shortfall: number;
}

export interface StockOutTotals {
  count: number;
  shortfall: number;
  buffers: StockOutBuffer[];
}

export interface ResourceUtilization {
  resource: string;
  /** Snapshot days on which this resource appeared. */
  snapshotDays: number;
  busyDays: number;
  downDays: number;
  offShiftDays: number;
  idleDays: number;
  busyFraction: number;
  downFraction: number;
  offShiftFraction: number;
  idleFraction: number;
}

export interface WipPoint {
  day: number;
  /** Jobs present in that day's snapshot. */
  jobs: number;
}

export interface ThroughputPoint {
  day: number;
  completedOrders: number;
  goodUnits: number;
}

export interface FactoryResults {
  /** Effective warmup cut applied to aggregates (0 = whole run). */
  warmupDays: number;
  orders: OrderBoardRow[];
  orderTotals: OrderTotals;
  pushProduction: PushProductionTotal[];
  scrap: ScrapYieldTotals;
  stockOuts: StockOutTotals;
  utilization: ResourceUtilization[];
  wipSeries: WipPoint[];
  throughputSeries: ThroughputPoint[];
}

/**
 * Which surface supplied the displayed KPI values. `backend` means the
 * trailing `run_summary` record (U8) was present; `derived` means the U6
 * client derivations are the only source (demo streams and pre-U8 APIs).
 */
export type ResultsKpiSource = "backend" | "derived";

export interface PreferredResultsKpis {
  source: ResultsKpiSource;
  /** Backend KPI window (post-warmup); undefined for derived results. */
  windowStart?: number;
  windowEnd?: number;
  ordersCompleted: number;
  ordersLate: number;
  stockoutEvents: number;
  /** Whole-window backend mean WIP; only defined for backend summaries. */
  meanWip?: number;
  products: RunSummaryProduct[];
  resources: RunSummaryResource[];
  buffers: RunSummaryBuffer[];
  meta?: RunSummaryMeta;
}

/**
 * Tile preference rule (KTD2/KTD3): when the stream carried a
 * `run_summary`, its post-warmup KPIs are the ground truth for whole-run
 * tiles; otherwise the client derivations remain the fallback. Per-day
 * series (`wipSeries`, `throughputSeries`) always stay client-derived
 * because the summary is whole-window only.
 *
 * Mapping is by identifier string exactly as emitted; no aliasing or
 * block resolution happens here (the wire names are authoritative).
 */
export function preferRunKpis(
  results: FactoryResults,
  summary?: RunSummaryPayload | null,
): PreferredResultsKpis {
  if (summary) {
    const { kpis, meta } = summary;
    return {
      source: "backend",
      windowStart: kpis.windowStart,
      windowEnd: kpis.windowEnd,
      ordersCompleted: kpis.ordersCompleted,
      ordersLate: kpis.ordersLate,
      stockoutEvents: kpis.stockoutEvents,
      meanWip: kpis.meanWip,
      products: kpis.products,
      resources: kpis.resources,
      buffers: kpis.buffers,
      meta,
    };
  }
  return {
    source: "derived",
    ordersCompleted: results.orderTotals.completed,
    ordersLate: results.orderTotals.late,
    stockoutEvents: results.stockOuts.count,
    products: [],
    resources: [],
    buffers: [],
  };
}

export interface PreferredUtilizationRow {
  resource: string;
  /** Busy/utilization fraction, 0..1. */
  utilization: number;
  /** Down/downtime fraction, 0..1. */
  downtimeFraction: number;
  jobsProcessed?: number;
  snapshotDays?: number;
  offShiftFraction?: number;
  idleFraction?: number;
  source: ResultsKpiSource;
}

/**
 * Utilization preference: backend utilization/downtime per resource when
 * the summary is present, falling back to the U6 day-end snapshot
 * fractions when absent. Off-shift/idle fractions stay snapshot-derived
 * even with a summary because the backend report does not carry them.
 */
export function preferUtilization(
  results: FactoryResults,
  summary?: RunSummaryPayload | null,
): PreferredUtilizationRow[] {
  if (!summary) {
    return results.utilization.map((entry) => ({
      resource: entry.resource,
      utilization: entry.busyFraction,
      downtimeFraction: entry.downFraction,
      snapshotDays: entry.snapshotDays,
      offShiftFraction: entry.offShiftFraction,
      idleFraction: entry.idleFraction,
      source: "derived",
    }));
  }
  return summary.kpis.resources.map((entry) => {
    const derived = results.utilization.find(
      (candidate) => candidate.resource === entry.resource,
    );
    return {
      resource: entry.resource,
      utilization: entry.utilization,
      downtimeFraction: entry.downtimeFraction,
      jobsProcessed: entry.jobsProcessed,
      snapshotDays: derived?.snapshotDays,
      offShiftFraction: derived?.offShiftFraction,
      idleFraction: derived?.idleFraction,
      source: "backend",
    };
  });
}

/** The Go run endpoint's output budget (16 MiB), mirrored client-side. */
export const RUN_OUTPUT_BUDGET_BYTES = 16 * 1024 * 1024;

export type BudgetTone = "green" | "amber" | "red";

/**
 * Budget meter bands: green below 50% of the budget, amber below 85%,
 * red at or above 85% (with 100%+ also flagged as over budget by the
 * caller). The estimate endpoint returns bytes, not percentages.
 */
export function getBudgetTone(
  estimatedBytes: number,
  budgetBytes: number = RUN_OUTPUT_BUDGET_BYTES,
): BudgetTone {
  if (!Number.isFinite(estimatedBytes) || !(budgetBytes > 0)) {
    return "red";
  }
  const ratio = Math.max(0, estimatedBytes) / budgetBytes;
  if (ratio < 0.5) {
    return "green";
  }
  if (ratio < 0.85) {
    return "amber";
  }
  return "red";
}

/** Meter fill width, clamped to 0..100 percent. */
export function getBudgetFillPercent(
  estimatedBytes: number,
  budgetBytes: number = RUN_OUTPUT_BUDGET_BYTES,
): number {
  if (!(budgetBytes > 0) || !Number.isFinite(estimatedBytes)) {
    return 100;
  }
  return Math.min(100, Math.max(0, (estimatedBytes / budgetBytes) * 100));
}

/** Human label for the meter: MB with one decimal, matching the task copy. */
export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes)) {
    return "— MB";
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const PUSH_ORDER_PREFIX = "push-";

function warmupCutoff(window?: ResultsWindow): number {
  const value = window?.warmupDays;
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

function withinWindow(time: number, cutoff: number): boolean {
  return time >= cutoff;
}

function percentage(part: number, whole: number): number {
  return whole > 0 ? (part / whole) * 100 : 0;
}

interface OrderAccumulator {
  id: string;
  scheduled: boolean;
  item?: string;
  quantity?: number;
  releaseDay?: number;
  dueDay?: number;
  released: boolean;
  completed?: { day: number; quantity: number; late: boolean };
  cancelledDay?: number;
}

/**
 * Orders board from `order_released` / `order_completed` / `order_cancelled`
 * events plus schedule orders. Push jobs (`order: "push-<item>"`) are *not*
 * orders and are reported separately by {@link derivePushProduction}.
 *
 * Window behaviour is documented in the module comment: rows resolved before
 * the warmup cut are excluded, still-open rows and pending releases inside
 * the window stay visible.
 */
export function deriveOrderBoard(
  events: readonly SimulationEvent[],
  schedule?: SimulationSchedule | null,
  window?: ResultsWindow,
): OrderBoard {
  const cutoff = warmupCutoff(window);
  const orders = new Map<string, OrderAccumulator>();

  const ensure = (id: string): OrderAccumulator => {
    const existing = orders.get(id);
    if (existing) {
      return existing;
    }
    const created: OrderAccumulator = { id, scheduled: false, released: false };
    orders.set(id, created);
    return created;
  };

  for (const order of schedule?.orders ?? []) {
    const entry = ensure(order.id);
    entry.scheduled = true;
    entry.item = order.item;
    entry.quantity = order.quantity;
    entry.releaseDay = order.releaseDay;
    entry.dueDay = order.dueDay;
  }

  for (const event of events) {
    switch (event.type) {
      case "order_released": {
        if (event.payload.order.startsWith(PUSH_ORDER_PREFIX)) {
          continue;
        }
        const entry = ensure(event.payload.order);
        entry.released = true;
        entry.item = event.payload.product;
        entry.quantity = event.payload.quantity;
        entry.releaseDay = Math.floor(event.time);
        break;
      }
      case "order_completed": {
        if (event.payload.order.startsWith(PUSH_ORDER_PREFIX)) {
          continue;
        }
        const entry = ensure(event.payload.order);
        entry.completed = {
          day: Math.floor(event.time),
          quantity: event.payload.quantity,
          late: event.payload.late,
        };
        break;
      }
      case "order_cancelled": {
        if (event.payload.order.startsWith(PUSH_ORDER_PREFIX)) {
          continue;
        }
        ensure(event.payload.order).cancelledDay = Math.floor(event.time);
        break;
      }
      default:
        break;
    }
  }

  const rows: OrderBoardRow[] = [];
  for (const entry of orders.values()) {
    const status = resolveOrderStatus(entry);
    const completedDay = entry.completed?.day;
    const resolvedDay =
      entry.cancelledDay ?? completedDay ?? entry.releaseDay;
    if (!orderInWindow(status, resolvedDay, cutoff)) {
      continue;
    }
    rows.push({
      id: entry.id,
      item: entry.item ?? "",
      quantity: entry.quantity ?? 0,
      releaseDay: entry.releaseDay,
      dueDay: entry.dueDay,
      status,
      fulfilledQuantity: entry.completed?.quantity ?? 0,
      completedDay,
      late: entry.completed?.late ?? false,
      dueDayLate:
        completedDay !== undefined &&
        entry.dueDay !== undefined &&
        completedDay > entry.dueDay,
      scheduled: entry.scheduled,
    });
  }

  rows.sort((left, right) => {
    const leftDay = left.releaseDay ?? Number.POSITIVE_INFINITY;
    const rightDay = right.releaseDay ?? Number.POSITIVE_INFINITY;
    if (leftDay !== rightDay) {
      return leftDay - rightDay;
    }
    return left.id.localeCompare(right.id);
  });

  const totals: OrderTotals = {
    completed: 0,
    late: 0,
    open: 0,
    pending: 0,
    cancelled: 0,
  };
  for (const row of rows) {
    switch (row.status) {
      case "completed":
        totals.completed += 1;
        break;
      case "completed-late":
        totals.completed += 1;
        totals.late += 1;
        break;
      case "open":
        totals.open += 1;
        break;
      case "pending":
        totals.pending += 1;
        break;
      case "cancelled":
        totals.cancelled += 1;
        break;
    }
  }

  return { rows, totals };
}

function resolveOrderStatus(entry: OrderAccumulator): OrderStatus {
  if (entry.cancelledDay !== undefined) {
    return "cancelled";
  }
  if (entry.completed) {
    return entry.completed.late ? "completed-late" : "completed";
  }
  if (entry.released) {
    return "open";
  }
  return "pending";
}

function orderInWindow(
  status: OrderStatus,
  resolvedDay: number | undefined,
  cutoff: number,
): boolean {
  if (cutoff === 0) {
    return true;
  }
  if (status === "open") {
    // A backlog item is relevant to the measured window even when it was
    // released during warmup; hiding it would erase a problem.
    return true;
  }
  if (resolvedDay === undefined) {
    return status === "pending";
  }
  return resolvedDay >= cutoff;
}

/**
 * Push-production volume: `job_created` events whose order id is
 * `push-<item>`, totalled per item. These are source pushes, not real
 * customer orders, so they never appear on the orders board.
 */
export function derivePushProduction(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): PushProductionTotal[] {
  const cutoff = warmupCutoff(window);
  const totals = new Map<string, PushProductionTotal>();
  for (const event of events) {
    if (
      event.type !== "job_created" ||
      !event.payload.order.startsWith(PUSH_ORDER_PREFIX) ||
      !withinWindow(event.time, cutoff)
    ) {
      continue;
    }
    const item = event.payload.order.slice(PUSH_ORDER_PREFIX.length);
    if (item.length === 0) {
      continue;
    }
    const existing = totals.get(item);
    if (existing) {
      existing.jobs += 1;
      existing.quantity += event.payload.quantity;
    } else {
      totals.set(item, {
        item,
        jobs: 1,
        quantity: event.payload.quantity,
      });
    }
  }
  return [...totals.values()].sort((left, right) =>
    left.item.localeCompare(right.item),
  );
}

/**
 * Scrap and yield totals from `step_finished`, grouped by the resource
 * reference exactly as emitted (no block resolution here — the grid's day
 * aggregates already resolve references for badges).
 */
export function deriveScrapYield(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): ScrapYieldTotals {
  const cutoff = warmupCutoff(window);
  const byResource = new Map<
    string,
    { good: number; scrap: number }
  >();
  let goodUnits = 0;
  let scrapUnits = 0;
  for (const event of events) {
    if (
      event.type !== "step_finished" ||
      !withinWindow(event.time, cutoff)
    ) {
      continue;
    }
    goodUnits += event.payload.good;
    scrapUnits += event.payload.scrap;
    const existing = byResource.get(event.payload.resource);
    if (existing) {
      existing.good += event.payload.good;
      existing.scrap += event.payload.scrap;
    } else {
      byResource.set(event.payload.resource, {
        good: event.payload.good,
        scrap: event.payload.scrap,
      });
    }
  }
  const resources: ResourceScrap[] = [...byResource.entries()]
    .map(([resource, totals]) => ({
      resource,
      good: totals.good,
      scrap: totals.scrap,
      scrapPercent: percentage(totals.scrap, totals.good + totals.scrap),
    }))
    .sort((left, right) => left.resource.localeCompare(right.resource));
  const totalUnits = goodUnits + scrapUnits;
  const scrapPercent = percentage(scrapUnits, totalUnits);
  return {
    goodUnits,
    scrapUnits,
    totalUnits,
    scrapPercent,
    yieldPercent: totalUnits > 0 ? 100 - scrapPercent : 0,
    resources,
  };
}

/** Stock-out count and shortfall totals, overall and per buffer/item. */
export function deriveStockOuts(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): StockOutTotals {
  const cutoff = warmupCutoff(window);
  const byBuffer = new Map<string, StockOutBuffer>();
  let count = 0;
  let shortfall = 0;
  for (const event of events) {
    if (event.type !== "stock_out" || !withinWindow(event.time, cutoff)) {
      continue;
    }
    count += 1;
    shortfall += event.payload.shortfall;
    const key = `${event.payload.buffer}|${event.payload.item}`;
    const existing = byBuffer.get(key);
    if (existing) {
      existing.count += 1;
      existing.shortfall += event.payload.shortfall;
    } else {
      byBuffer.set(key, {
        buffer: event.payload.buffer,
        item: event.payload.item,
        count: 1,
        shortfall: event.payload.shortfall,
      });
    }
  }
  const buffers = [...byBuffer.values()].sort((left, right) => {
    const byBufferName = left.buffer.localeCompare(right.buffer);
    return byBufferName !== 0
      ? byBufferName
      : left.item.localeCompare(right.item);
  });
  return { count, shortfall, buffers };
}

function emptyStatusDays(): Record<DaySnapshotStatus, number> {
  return { idle: 0, busy: 0, down: 0, off_shift: 0 };
}

/**
 * Day fractions per resource from day-end snapshot statuses. Each snapshot
 * day on which a resource appears contributes exactly one sampled status, so
 * the four fractions sum to 1 per resource. This is day-end sampling, not
 * intraday busy time — UI copy must say so.
 */
export function deriveUtilization(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): ResourceUtilization[] {
  const cutoff = warmupCutoff(window);
  const index = buildDayIndex(events);
  const byResource = new Map<string, Record<DaySnapshotStatus, number>>();
  for (const day of index.days) {
    if (!withinWindow(day, cutoff)) {
      continue;
    }
    const payload = index.byDay.get(day);
    if (!payload) {
      continue;
    }
    // A resource appears at most once per snapshot on today's wire; collapse
    // duplicates deterministically (later entry wins) so a malformed stream
    // cannot create fractions above 1.
    const statuses = new Map<string, DaySnapshotStatus>();
    for (const resource of payload.resources) {
      statuses.set(resource.resource, resource.status);
    }
    for (const [resource, status] of statuses) {
      const days = byResource.get(resource) ?? emptyStatusDays();
      days[status] += 1;
      byResource.set(resource, days);
    }
  }
  const result: ResourceUtilization[] = [];
  for (const [resource, days] of byResource) {
    const snapshotDays =
      days.idle + days.busy + days.down + days.off_shift;
    result.push({
      resource,
      snapshotDays,
      busyDays: days.busy,
      downDays: days.down,
      offShiftDays: days.off_shift,
      idleDays: days.idle,
      busyFraction: days.busy / snapshotDays,
      downFraction: days.down / snapshotDays,
      offShiftFraction: days.off_shift / snapshotDays,
      idleFraction: days.idle / snapshotDays,
    });
  }
  return result.sort((left, right) =>
    left.resource.localeCompare(right.resource),
  );
}

/**
 * Work-in-progress series: job count in each day-end snapshot. Snapshot
 * payloads are the sole WIP source (never `job_created`/`job_moved` deltas),
 * so there is no double counting. Demo streams yield an empty series.
 */
export function deriveWipSeries(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): WipPoint[] {
  const cutoff = warmupCutoff(window);
  const index = buildDayIndex(events);
  const series: WipPoint[] = [];
  for (const day of index.days) {
    if (!withinWindow(day, cutoff)) {
      continue;
    }
    const payload = index.byDay.get(day);
    if (!payload) {
      continue;
    }
    series.push({ day, jobs: payload.jobs.length });
  }
  return series;
}

/**
 * Throughput series: completions and good units per day from events (the
 * snapshot has no completion counter). Days appear when either source has
 * data, ascending.
 */
export function deriveThroughputSeries(
  events: readonly SimulationEvent[],
  window?: ResultsWindow,
): ThroughputPoint[] {
  const cutoff = warmupCutoff(window);
  const byDay = new Map<number, ThroughputPoint>();
  const ensure = (day: number): ThroughputPoint => {
    const existing = byDay.get(day);
    if (existing) {
      return existing;
    }
    const point: ThroughputPoint = {
      day,
      completedOrders: 0,
      goodUnits: 0,
    };
    byDay.set(day, point);
    return point;
  };
  for (const event of events) {
    if (!withinWindow(event.time, cutoff)) {
      continue;
    }
    const day = Math.floor(event.time);
    if (event.type === "order_completed") {
      ensure(day).completedOrders += 1;
    } else if (event.type === "step_finished") {
      ensure(day).goodUnits += event.payload.good;
    }
  }
  return [...byDay.values()].sort((left, right) => left.day - right.day);
}

interface ResultsCacheEntry {
  noSchedule: Map<number, FactoryResults>;
  bySchedule: WeakMap<object, Map<number, FactoryResults>>;
}

const resultsCache = new WeakMap<
  readonly SimulationEvent[],
  ResultsCacheEntry
>();

/**
 * All results derivations composed. Cached by events-array identity plus
 * schedule identity plus warmup cut, so playback ticks reuse one derivation
 * instead of re-walking the stream (same contract as `daily-state.ts`:
 * arrays and schedule objects are immutable once derived from).
 */
export function deriveResults(
  events: readonly SimulationEvent[],
  schedule?: SimulationSchedule | null,
  window?: ResultsWindow,
): FactoryResults {
  const cutoff = warmupCutoff(window);
  let entry = resultsCache.get(events);
  if (!entry) {
    entry = { noSchedule: new Map(), bySchedule: new WeakMap() };
    resultsCache.set(events, entry);
  }
  let cache: Map<number, FactoryResults>;
  if (schedule) {
    let scheduleCache = entry.bySchedule.get(schedule);
    if (!scheduleCache) {
      scheduleCache = new Map();
      entry.bySchedule.set(schedule, scheduleCache);
    }
    cache = scheduleCache;
  } else {
    cache = entry.noSchedule;
  }
  const cached = cache.get(cutoff);
  if (cached) {
    return cached;
  }
  const board = deriveOrderBoard(events, schedule, { warmupDays: cutoff });
  const results: FactoryResults = {
    warmupDays: cutoff,
    orders: board.rows,
    orderTotals: board.totals,
    pushProduction: derivePushProduction(events, { warmupDays: cutoff }),
    scrap: deriveScrapYield(events, { warmupDays: cutoff }),
    stockOuts: deriveStockOuts(events, { warmupDays: cutoff }),
    utilization: deriveUtilization(events, { warmupDays: cutoff }),
    wipSeries: deriveWipSeries(events, { warmupDays: cutoff }),
    throughputSeries: deriveThroughputSeries(events, {
      warmupDays: cutoff,
    }),
  };
  cache.set(cutoff, results);
  return results;
}

/**
 * WIP value for a playback day: the latest snapshot point at or before the
 * requested day, or `undefined` when no snapshot precedes it (demo streams
 * included — no fabricated zero).
 */
export function getWipAtDay(
  series: readonly WipPoint[],
  day: number,
): number | undefined {
  if (!Number.isFinite(day)) {
    return undefined;
  }
  const target = Math.floor(day);
  let value: number | undefined;
  for (const point of series) {
    if (point.day > target) {
      break;
    }
    value = point.jobs;
  }
  return value;
}
