import type {
  DaySnapshotBuffer,
  DaySnapshotJob,
  DaySnapshotPayload,
  DaySnapshotResource,
  DaySnapshotStatus,
  SimulationEvent,
} from "./run-events";

/**
 * Pure derivations over `day_snapshot` events. No React/DOM here: every
 * function takes plain events (or a prebuilt index) and returns plain data,
 * so seeking is a pure lookup — {@link getSnapshotAtDay} for day 5 after
 * seeking 10 -> 5 returns exactly the day-5 snapshot.
 *
 * Memoization: {@link buildDayIndex} and {@link getStacksOverTime} results
 * are cached by events-array identity in WeakMaps, so the grid, run bar,
 * and editor share one index build per events array instead of rebuilding
 * on every playback tick. Callers must treat events arrays (and the
 * returned index/stacks) as immutable once derived from — playback arrays
 * are created fresh per run and never mutated, and a new array identity
 * rebuilds. The caches key only on identity (never on playback history),
 * so seek purity is unchanged.
 */

export interface DayIndex {
  /** Snapshot days (event `time` values), ascending, de-duplicated. */
  days: number[];
  /** Day -> snapshot payload. A later snapshot for the same day wins. */
  byDay: Map<number, DaySnapshotPayload>;
}

export interface StackPoint {
  day: number;
  level: number;
}

export type StackSeriesPoint = StackPoint;

export type StacksOverTime = Map<string, StackPoint[]>;

/** Minimal block shape needed to resolve snapshot references. */
export interface SnapshotBlockRef {
  id: string;
  name?: string;
  config?: {
    name?: string;
    /**
     * Model parts, used to resolve buffer capacity on the grid face. The
     * minimal shape keeps this module independent of the editor model while
     * staying structurally compatible with `SimulationBlock`.
     */
    parts?: readonly {
      type: string;
      item?: string;
      capacity?: number;
    }[];
  };
}

export type SnapshotMachineState = "idle" | "working" | "failed" | "offline";

export interface SnapshotJobMarker {
  job: DaySnapshotJob;
  /** Owning block id, when the job location resolves to a known block. */
  blockId?: string;
  location: string;
}

export interface DayGridState {
  machineStates: Map<string, SnapshotMachineState>;
  resourcesByBlock: Map<string, DaySnapshotResource[]>;
  buffersByBlock: Map<string, DaySnapshotBuffer[]>;
  jobsByBlock: Map<string, DaySnapshotJob[]>;
  /** One marker per job in the snapshot, resolved or not. */
  markers: SnapshotJobMarker[];
}

export interface BlockDailyState {
  buffers: DaySnapshotBuffer[];
  /** Alias of {@link BlockDailyState.buffers} for readability at call sites. */
  bufferLevels: DaySnapshotBuffer[];
  resources: DaySnapshotResource[];
  resource?: DaySnapshotResource;
  status?: DaySnapshotStatus;
  currentJob: string | null;
  jobs: DaySnapshotJob[];
}

const dayIndexByEvents = new WeakMap<readonly SimulationEvent[], DayIndex>();

const stacksByIndex = new WeakMap<DayIndex, StacksOverTime>();

let dayIndexBuildCount = 0;

/**
 * Diagnostic count of actual day-index builds (cache misses) since module
 * load. Repeated derivations over the same events-array identity return
 * the cached index without incrementing this counter; a different array
 * identity rebuilds and increments it. Exported for memoization pin tests.
 */
export function getDayIndexBuildCount(): number {
  return dayIndexBuildCount;
}

export function buildDayIndex(
  events: readonly SimulationEvent[],
): DayIndex {
  const cached = dayIndexByEvents.get(events);
  if (cached) {
    return cached;
  }
  dayIndexBuildCount += 1;
  const byDay = new Map<number, DaySnapshotPayload>();
  for (const event of events) {
    if (event.type === "day_snapshot") {
      byDay.set(event.time, event.payload);
    }
  }
  const index: DayIndex = {
    days: [...byDay.keys()].sort((a, b) => a - b),
    byDay,
  };
  dayIndexByEvents.set(events, index);
  return index;
}

function asDayIndex(
  indexOrEvents: DayIndex | readonly SimulationEvent[],
): DayIndex {
  if (Array.isArray(indexOrEvents)) {
    return buildDayIndex(indexOrEvents);
  }
  return indexOrEvents as DayIndex;
}

/**
 * The snapshot day used for a requested day: the nearest snapshot day
 * less than or equal to `day`, or `undefined` when no snapshot exists
 * at or before it (e.g. streams without snapshots, or `day` before the
 * first snapshot).
 */
export function resolveSnapshotDay(
  indexOrEvents: DayIndex | readonly SimulationEvent[],
  day: number,
): number | undefined {
  if (!Number.isFinite(day)) {
    return undefined;
  }
  const { days } = asDayIndex(indexOrEvents);
  let low = 0;
  let high = days.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (days[middle] <= day) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low === 0 ? undefined : days[low - 1];
}

/**
 * Exact-day snapshot lookup with floor snapping: returns the payload of
 * the nearest snapshot day <= `day` (see {@link resolveSnapshotDay}), or
 * `undefined` when there is none. Pure: derived only from the given
 * index/events, never from playback history.
 */
export function getSnapshotAtDay(
  indexOrEvents: DayIndex | readonly SimulationEvent[],
  day: number,
): DaySnapshotPayload | undefined {
  const index = asDayIndex(indexOrEvents);
  const snapshotDay = resolveSnapshotDay(index, day);
  return snapshotDay === undefined ? undefined : index.byDay.get(snapshotDay);
}

export function stackKey(buffer: string, item: string): string {
  return `${buffer}|${item}`;
}

/**
 * Buffer levels over time, keyed by `${buffer}|${item}`. Points come from
 * `day_snapshot` buffers only — `stock_changed` deltas are never folded
 * in, so there is no double-counting and no forward-fill: a series has
 * exactly the snapshot days on which that buffer/item appears.
 * Streams without snapshots yield an empty map.
 */
export function getStacksOverTime(
  eventsOrIndex: readonly SimulationEvent[] | DayIndex,
): StacksOverTime {
  const index = asDayIndex(eventsOrIndex);
  const cached = stacksByIndex.get(index);
  if (cached) {
    return cached;
  }
  const series: StacksOverTime = new Map();
  for (const day of index.days) {
    const payload = index.byDay.get(day);
    if (!payload) {
      continue;
    }
    for (const buffer of payload.buffers) {
      const key = stackKey(buffer.buffer, buffer.item);
      const points = series.get(key);
      const point: StackPoint = { day, level: buffer.quantity };
      if (points) {
        points.push(point);
      } else {
        series.set(key, [point]);
      }
    }
  }
  // Allow bracket access (`series["b1|item"]`) alongside `series.get(...)`
  // without affecting Map equality/iteration (non-enumerable).
  for (const [key, points] of series) {
    Object.defineProperty(series, key, {
      value: points,
      enumerable: false,
      configurable: true,
    });
  }
  stacksByIndex.set(index, series);
  return series;
}

/** One small-multiples panel: a single `${buffer}|${item}` stack series. */
export interface StackPanel {
  key: string;
  buffer: string;
  item: string;
  points: StackPoint[];
  /** Buffer capacity for this panel, when known (see {@link resolveStackCapacity}). */
  capacity?: number;
  /** Max of `points[].level` and `capacity` (so a capacity line fits its panel). */
  maxLevel: number;
}

/**
 * Resolve the capacity for a stack series from a capacities map keyed by
 * `${buffer}|${item}`. Snapshot buffer names are block names or compiled
 * buffer ids (e.g. `"Cutter/buffer"`), which rarely equal the map keys the
 * editor builds from block ids/names, so after an exact-key miss we fall
 * back to item-only matching: any key whose item part (after the last `|`)
 * equals this series' item. When several buffers share an item, the
 * largest matching capacity wins (documented approximation: the line then
 * sits at or above every candidate buffer's capacity rather than picking
 * an arbitrary one). Returns `undefined` when nothing matches.
 */
export function resolveStackCapacity(
  key: string,
  item: string,
  capacities?: ReadonlyMap<string, number>,
): number | undefined {
  if (!capacities) {
    return undefined;
  }
  const exact = capacities.get(key);
  if (exact !== undefined) {
    return exact;
  }
  let best: number | undefined;
  for (const [candidateKey, capacity] of capacities) {
    const candidateItem = candidateKey.slice(candidateKey.lastIndexOf("|") + 1);
    if (candidateItem === item && (best === undefined || capacity > best)) {
      best = capacity;
    }
  }
  return best;
}

/**
 * Split stacks-over-time into one panel per `buffer|item` series (small
 * multiples), attaching a capacity per panel when `capacities` resolves
 * one (see {@link resolveStackCapacity}).
 */
export function buildStackPanels(
  stacks: StacksOverTime,
  capacities?: ReadonlyMap<string, number>,
): StackPanel[] {
  const panels: StackPanel[] = [];
  for (const [key, points] of stacks) {
    const separator = key.lastIndexOf("|");
    const buffer = separator >= 0 ? key.slice(0, separator) : key;
    const item = separator >= 0 ? key.slice(separator + 1) : key;
    const capacity = resolveStackCapacity(key, item, capacities);
    let maxLevel = capacity ?? 0;
    for (const point of points) {
      maxLevel = Math.max(maxLevel, point.level);
    }
    panels.push({ key, buffer, item, points, capacity, maxLevel });
  }
  return panels;
}

/**
 * Day-axis ticks for a shared horizon axis: endpoints plus intermediate
 * ticks at a "nice" step (1/2/5 × 10^n days) chosen for ~8 intervals, so a
 * 365-day horizon yields 6–12 ticks instead of min/max only. Ticks are
 * ascending integers within `[minDay, maxDay]`.
 */
export function getDayTicks(minDay: number, maxDay: number): number[] {
  if (!Number.isFinite(minDay) || !Number.isFinite(maxDay) || maxDay < minDay) {
    return [];
  }
  const start = Math.round(minDay);
  const end = Math.round(maxDay);
  if (end <= start) {
    return [start];
  }
  const rawStep = (end - start) / 8;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const normalized = rawStep / magnitude;
  const nice =
    normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  const step = Math.max(1, Math.round(nice * magnitude));
  const ticks: number[] = [start];
  for (
    let tick = Math.ceil(start / step) * step;
    tick < end;
    tick += step
  ) {
    if (tick > start) {
      ticks.push(tick);
    }
  }
  ticks.push(end);
  return ticks;
}

/**
 * Status presentation shared by grid faces and inspector detail so state
 * is never conveyed by color alone: every status has a text glyph plus a
 * label (used as visible text and in aria-labels). Keys cover the four
 * snapshot statuses plus the legacy-event machine states the grid derives
 * (`completed`) and the generic `warning`/`error` severities.
 */
export type StatusPresentationKey =
  | DaySnapshotStatus
  | "completed"
  | "warning"
  | "error";

export interface StatusPresentation {
  /** Short text glyph rendered aria-hidden next to the label. */
  glyph: string;
  /** Human-readable status label (visible text / aria-label text). */
  label: string;
}

export const STATUS_PRESENTATION: Record<
  StatusPresentationKey,
  StatusPresentation
> = {
  idle: { glyph: "○", label: "Idle" },
  busy: { glyph: "●", label: "Busy" },
  down: { glyph: "✕", label: "Down" },
  off_shift: { glyph: "◐", label: "Off shift" },
  completed: { glyph: "✓", label: "Completed" },
  warning: { glyph: "!", label: "Warning" },
  error: { glyph: "✕", label: "Error" },
};

function blockLabel(block: SnapshotBlockRef): string | undefined {
  return block.name ?? block.config?.name;
}

/**
 * Resolve a snapshot/event reference (resource, buffer, step, or job
 * location) to its block. Matches by exact block id, then exact block
 * name (first match wins, preserving the grid's historical duplicate-name
 * behaviour), then by compiled prefix: `"<block>/buffer"`,
 * `"<block>/resource"`, `"<block>/step"`, `"<block>/in"`,
 * `"<block>/out"`, `"<block>/pending"` etc. resolve to the owning block
 * (longest matching label wins).
 *
 * This is the single resolver shared by snapshot derivation, legacy demo
 * event resolution, and day aggregates.
 */
export function resolveBlockReference<T extends SnapshotBlockRef>(
  reference: string,
  blocks: readonly T[],
): T | undefined {
  if (!reference) {
    return undefined;
  }
  const byId = blocks.find((block) => block.id === reference);
  if (byId) {
    return byId;
  }
  const byName = blocks.find((block) => blockLabel(block) === reference);
  if (byName) {
    return byName;
  }
  let best: { block: T; length: number } | undefined;
  for (const block of blocks) {
    for (const label of [block.id, blockLabel(block)]) {
      if (
        label &&
        reference.startsWith(`${label}/`) &&
        (!best || label.length > best.length)
      ) {
        best = { block, length: label.length };
      }
    }
  }
  return best?.block;
}

/** Block id for a snapshot/event reference; see {@link resolveBlockReference}. */
export function resolveSnapshotBlockId(
  reference: string,
  blocks: readonly SnapshotBlockRef[],
): string | undefined {
  return resolveBlockReference(reference, blocks)?.id;
}

/**
 * Per-block, per-day event aggregate. Every field is a count/sum over the
 * intraday events of exactly one day. These are badges only: snapshot
 * payloads remain the sole source of grid state (KTD8), so nothing here is
 * folded into buffer levels, stacks, or machine status.
 */
export interface BlockDayAggregate {
  /** Number of `stock_out` events for the block. */
  stockOutCount: number;
  /** Sum of `shortfall` across the block's stock-out events. */
  shortfallSum: number;
  /** Sum of `scrap` from the block's `step_finished` events. */
  scrapCount: number;
  /** Sum of `good` from the block's `step_finished` events. */
  goodCount: number;
  /** Number of `resource_shift` transitions for the block. */
  shiftTransitions: number;
  /** Number of `resource_failed` events for the block. */
  failedCount: number;
}

/** Aggregates for one day, keyed by resolved block id. */
export type DayBlockAggregates = Map<string, BlockDayAggregate>;

/** All day-scoped event aggregates for a stream, keyed by floored day. */
export interface DayAggregates {
  byDay: Map<number, DayBlockAggregates>;
}

const aggregatesByEvents = new WeakMap<
  readonly SimulationEvent[],
  WeakMap<readonly SnapshotBlockRef[], DayAggregates>
>();

function emptyBlockDayAggregate(): BlockDayAggregate {
  return {
    stockOutCount: 0,
    shortfallSum: 0,
    scrapCount: 0,
    goodCount: 0,
    shiftTransitions: 0,
    failedCount: 0,
  };
}

function aggregateBucket(
  aggregates: DayAggregates,
  day: number,
): DayBlockAggregates {
  const existing = aggregates.byDay.get(day);
  if (existing) {
    return existing;
  }
  const bucket: DayBlockAggregates = new Map();
  aggregates.byDay.set(day, bucket);
  return bucket;
}

function blockAggregate(
  bucket: DayBlockAggregates,
  blockId: string,
): BlockDayAggregate {
  const existing = bucket.get(blockId);
  if (existing) {
    return existing;
  }
  const aggregate = emptyBlockDayAggregate();
  bucket.set(blockId, aggregate);
  return aggregate;
}

/**
 * Aggregate intraday events into day-scoped, per-block counts. Event time
 * is floored to its day. References are resolved with
 * {@link resolveBlockReference}, so compiled ids (`"Cutter/resource"`,
 * `"Cutter/step"`, `"Cutter/buffer"`, `"Cutter/in"`, `"Cutter/out"`) and
 * plain block names both bind to the owning block. Unresolved references
 * are ignored here; the snapshot unresolved-chip covers grid references.
 *
 * Memoized by events-array identity then blocks-array identity, matching
 * {@link buildDayIndex}: playback ticks reuse one aggregate build instead
 * of re-walking the stream. Arrays are treated as immutable.
 */
export function getDayAggregates(
  events: readonly SimulationEvent[],
  blocks: readonly SnapshotBlockRef[],
): DayAggregates {
  let byBlocks = aggregatesByEvents.get(events);
  if (!byBlocks) {
    byBlocks = new WeakMap();
    aggregatesByEvents.set(events, byBlocks);
  }
  const cached = byBlocks.get(blocks);
  if (cached) {
    return cached;
  }

  const aggregates: DayAggregates = { byDay: new Map() };
  for (const event of events) {
    const day = Math.floor(event.time);
    switch (event.type) {
      case "stock_out": {
        const block = resolveBlockReference(event.payload.buffer, blocks);
        if (block) {
          const aggregate = blockAggregate(aggregateBucket(aggregates, day), block.id);
          aggregate.stockOutCount += 1;
          aggregate.shortfallSum += event.payload.shortfall;
        }
        break;
      }
      case "step_finished": {
        const block = resolveBlockReference(event.payload.resource, blocks);
        if (block) {
          const aggregate = blockAggregate(aggregateBucket(aggregates, day), block.id);
          aggregate.scrapCount += event.payload.scrap;
          aggregate.goodCount += event.payload.good;
        }
        break;
      }
      case "resource_shift": {
        const block = resolveBlockReference(event.payload.resource, blocks);
        if (block) {
          blockAggregate(
            aggregateBucket(aggregates, day),
            block.id,
          ).shiftTransitions += 1;
        }
        break;
      }
      case "resource_failed": {
        const block = resolveBlockReference(event.payload.resource, blocks);
        if (block) {
          blockAggregate(aggregateBucket(aggregates, day), block.id).failedCount += 1;
        }
        break;
      }
      default:
        break;
    }
  }

  byBlocks.set(blocks, aggregates);
  return aggregates;
}

/** Current-day aggregate for one block, or `undefined` when it has none. */
export function getBlockDayAggregate(
  aggregates: DayAggregates,
  day: number,
  blockId: string,
): BlockDayAggregate | undefined {
  return aggregates.byDay.get(Math.floor(day))?.get(blockId);
}

/**
 * One WIP marker descriptor. Descriptors carry full job detail so the grid
 * never has to re-derive tooltip text from raw snapshot jobs, and `slot`
 * keeps markers for jobs at the same block visually distinct (wrapped by
 * the grid into rows).
 */
export interface SnapshotJobDescriptor {
  job: string;
  /** Raw order id ("" for push-source jobs). */
  order: string;
  /** Display order: raw id, "push" for `push-*`, or "no order". */
  orderLabel: string;
  /** Raw next-step id, or null when the snapshot has none. */
  nextStep: string | null;
  quantity: number;
  location: string;
  /** Owning block id, absent when the location does not resolve. */
  blockId?: string;
  /** Index among this block's jobs, for marker offsets. */
  slot: number;
  /** True when the location does not match any block in the current model. */
  unresolved: boolean;
  /** Accessible detail line including job, order, next step, and quantity. */
  label: string;
}

/** Display form of a snapshot order id (`push-<item>` -> "push"). */
export function snapshotOrderLabel(order: string): string {
  if (!order) {
    return "no order";
  }
  return order.startsWith("push-") ? "push" : order;
}

function quantityLabel(quantity: number): string {
  return `${quantity} ${quantity === 1 ? "unit" : "units"}`;
}

/**
 * Derive one descriptor per snapshot job, resolved or not. Unresolved
 * locations keep `unresolved: true` and no `blockId` so the grid can surface
 * them in its warning chip instead of silently dropping them.
 */
export function deriveJobMarkerDescriptors(
  payload: DaySnapshotPayload | undefined | null,
  blocks: readonly SnapshotBlockRef[],
): SnapshotJobDescriptor[] {
  const descriptors: SnapshotJobDescriptor[] = [];
  if (!payload) {
    return descriptors;
  }
  const nextSlotByBlock = new Map<string, number>();
  for (const job of payload.jobs) {
    const block = resolveBlockReference(job.location, blocks);
    const orderLabel = snapshotOrderLabel(job.order);
    const nextStep = job.next_step.length > 0 ? job.next_step : null;
    let slot = 0;
    if (block) {
      slot = nextSlotByBlock.get(block.id) ?? 0;
      nextSlotByBlock.set(block.id, slot + 1);
    }
    const destination = block ? (blockLabel(block) ?? block.id) : job.location;
    const detail = [
      orderLabel,
      nextStep ? `next step ${nextStep}` : null,
      quantityLabel(job.quantity),
    ]
      .filter((part): part is string => part !== null)
      .join(", ");
    descriptors.push({
      job: job.job,
      order: job.order,
      orderLabel,
      nextStep,
      quantity: job.quantity,
      location: job.location,
      blockId: block?.id,
      slot,
      unresolved: !block,
      label: block
        ? `Job ${job.job} at ${destination}: ${detail}`
        : `Job ${job.job} has unresolved location ${job.location}: ${detail}`,
    });
  }
  return descriptors;
}

export type UnresolvedReferenceKind = "job" | "resource";

export interface UnresolvedReference {
  kind: UnresolvedReferenceKind;
  /** Raw snapshot reference that did not match a block. */
  reference: string;
  /** Short display label: the job id, or the resource reference. */
  label: string;
}

/**
 * Snapshot references the current model cannot place. The grid renders
 * these as a warning chip (count + names in its tooltip) rather than
 * dropping them silently.
 */
export function deriveUnresolvedReferences(
  payload: DaySnapshotPayload | undefined | null,
  blocks: readonly SnapshotBlockRef[],
): UnresolvedReference[] {
  const unresolved: UnresolvedReference[] = [];
  if (!payload) {
    return unresolved;
  }
  for (const job of payload.jobs) {
    if (!resolveBlockReference(job.location, blocks)) {
      unresolved.push({ kind: "job", reference: job.location, label: job.job });
    }
  }
  for (const resource of payload.resources) {
    if (!resolveBlockReference(resource.resource, blocks)) {
      unresolved.push({
        kind: "resource",
        reference: resource.resource,
        label: resource.resource,
      });
    }
  }
  return unresolved;
}

/**
 * Capacity for a block's buffer part holding `item`, when the model has
 * one. Synthesized snapshot buffers (`"<block>/in"`, `"<block>/out"`) have
 * no model buffer part and therefore no capacity.
 */
export function resolveBufferCapacity(
  block: SnapshotBlockRef | undefined | null,
  item: string,
): number | undefined {
  const parts = block?.config?.parts;
  if (!parts) {
    return undefined;
  }
  const part = parts.find(
    (candidate) => candidate.type === "buffer" && candidate.item === item,
  );
  return part?.capacity !== undefined &&
    Number.isFinite(part.capacity) &&
    part.capacity > 0
    ? part.capacity
    : undefined;
}

/**
 * Grid face fill data for one snapshot buffer. `percent` is clamped to
 * 0..100 and is absent when capacity is unknown (level-only display).
 */
export interface BufferFill {
  buffer: string;
  item: string;
  level: number;
  capacity?: number;
  percent?: number;
}

export function deriveBufferFill(
  buffer: DaySnapshotBuffer,
  block?: SnapshotBlockRef | null,
): BufferFill {
  const capacity = resolveBufferCapacity(block, buffer.item);
  return {
    buffer: buffer.buffer,
    item: buffer.item,
    level: buffer.quantity,
    capacity,
    percent:
      capacity === undefined
        ? undefined
        : Math.min(100, Math.max(0, (buffer.quantity / capacity) * 100)),
  };
}

export function snapshotStatusToMachineState(
  status: DaySnapshotStatus,
): SnapshotMachineState {
  switch (status) {
    case "busy":
      return "working";
    case "down":
      return "failed";
    case "off_shift":
      return "offline";
    case "idle":
      return "idle";
  }
}

/**
 * Derive everything the grid needs from one day snapshot: machine state
 * per block (from resources), one job marker per job, and buffer levels
 * per block. Unresolvable references are kept out of the per-block maps
 * but jobs still appear in `markers` (with no `blockId`).
 */
export function deriveDayGridState(
  payload: DaySnapshotPayload | undefined | null,
  blocks: readonly SnapshotBlockRef[],
): DayGridState {
  const machineStates = new Map<string, SnapshotMachineState>();
  const resourcesByBlock = new Map<string, DaySnapshotResource[]>();
  const buffersByBlock = new Map<string, DaySnapshotBuffer[]>();
  const jobsByBlock = new Map<string, DaySnapshotJob[]>();
  const markers: SnapshotJobMarker[] = [];

  if (!payload) {
    return { machineStates, resourcesByBlock, buffersByBlock, jobsByBlock, markers };
  }

  const pushTo = <T,>(map: Map<string, T[]>, key: string, value: T) => {
    const existing = map.get(key);
    if (existing) {
      existing.push(value);
    } else {
      map.set(key, [value]);
    }
  };

  for (const resource of payload.resources) {
    const blockId = resolveSnapshotBlockId(resource.resource, blocks);
    if (!blockId) {
      continue;
    }
    pushTo(resourcesByBlock, blockId, resource);
    machineStates.set(blockId, snapshotStatusToMachineState(resource.status));
  }

  for (const buffer of payload.buffers) {
    const blockId = resolveSnapshotBlockId(buffer.buffer, blocks);
    if (!blockId) {
      continue;
    }
    pushTo(buffersByBlock, blockId, buffer);
  }

  for (const job of payload.jobs) {
    const blockId = resolveSnapshotBlockId(job.location, blocks);
    markers.push({ job, blockId, location: job.location });
    if (blockId) {
      pushTo(jobsByBlock, blockId, job);
    }
  }

  return { machineStates, resourcesByBlock, buffersByBlock, jobsByBlock, markers };
}

export const deriveSnapshotGridState = deriveDayGridState;

/** Daily state for a single block within one snapshot (inspector use). */
export function deriveDailyStateForBlock(
  payload: DaySnapshotPayload | undefined | null,
  block: SnapshotBlockRef,
): BlockDailyState {
  const empty: BlockDailyState = {
    buffers: [],
    bufferLevels: [],
    resources: [],
    currentJob: null,
    jobs: [],
  };
  if (!payload || !block) {
    return empty;
  }
  const buffers = payload.buffers.filter(
    (buffer) => resolveSnapshotBlockId(buffer.buffer, [block]) === block.id,
  );
  const resources = payload.resources.filter(
    (resource) => resolveSnapshotBlockId(resource.resource, [block]) === block.id,
  );
  const jobs = payload.jobs.filter(
    (job) => resolveSnapshotBlockId(job.location, [block]) === block.id,
  );
  const resource = resources[0];
  return {
    buffers,
    bufferLevels: buffers,
    resources,
    resource,
    status: resource?.status,
    currentJob: resource?.current_job ?? null,
    jobs,
  };
}

export const deriveBlockDailyState = deriveDailyStateForBlock;
export const getBlockDailyState = deriveDailyStateForBlock;
export const getDailyStateForBlock = deriveDailyStateForBlock;
