type EventEnvelope<T extends string, P> = {
  seq: number;
  time: number;
  type: T;
  payload: P;
};

export type SimulationEvent =
  | EventEnvelope<
      "order_released",
      { order: string; product: string; quantity: number }
    >
  | EventEnvelope<
      "order_completed",
      { order: string; quantity: number; late: boolean }
    >
  | EventEnvelope<"order_cancelled", { order: string }>
  | EventEnvelope<
      "job_created",
      { job: string; order: string; quantity: number }
    >
  | EventEnvelope<"job_moved", { job: string; from: string; to: string }>
  | EventEnvelope<
      "step_started",
      { job: string; step: string; resource: string }
    >
  | EventEnvelope<
      "step_finished",
      {
        job: string;
        step: string;
        resource: string;
        good: number;
        scrap: number;
      }
    >
  | EventEnvelope<
      "step_interrupted",
      { id: string; step: string; resource: string }
    >
  | EventEnvelope<"resource_failed", { resource: string }>
  | EventEnvelope<"resource_repaired", { resource: string }>
  | EventEnvelope<"resource_shift", { resource: string; on_shift: boolean }>
  | EventEnvelope<
      "stock_changed",
      { buffer: string; item: string; delta: number; level: number }
    >
  | EventEnvelope<
      "stock_out",
      { buffer: string; item: string; shortfall: number }
    >
  | EventEnvelope<"day_snapshot", DaySnapshotPayload>
  | EventEnvelope<"run_summary", RunSummaryPayload>;

export type SimulationRunSource = "simulator" | "demo";

export type DaySnapshotStatus = "idle" | "busy" | "down" | "off_shift";

export interface DaySnapshotBuffer {
  buffer: string;
  item: string;
  quantity: number;
}

export interface DaySnapshotResource {
  resource: string;
  status: DaySnapshotStatus;
  current_job: string | null;
}

export interface DaySnapshotJob {
  job: string;
  order: string;
  next_step: string;
  location: string;
  quantity: number;
}

export interface DaySnapshotPayload {
  buffers: DaySnapshotBuffer[];
  resources: DaySnapshotResource[];
  jobs: DaySnapshotJob[];
}

/**
 * Trailing `run_summary` KPI record (U8/U9). Shapes below mirror the
 * held backend validator exactly (`backend/internal/simdomain/events.go`
 * at commit 8833339): exact keys at every level, non-negative safe
 * integers for counts, finite non-negative numbers for rates/fractions,
 * utilization/downtime within [0, 1], and 16-character lowercase hex
 * model/scenario hashes.
 */
export interface RunSummaryProduct {
  product: string;
  completed: number;
  throughputPerTick: number;
  meanCycleTime: number;
  p95CycleTime: number;
}

export interface RunSummaryResource {
  resource: string;
  /** Fraction of the measured window busy, 0..1. */
  utilization: number;
  /** Fraction of the measured window down, 0..1. */
  downtimeFraction: number;
  jobsProcessed: number;
}

export interface RunSummaryBuffer {
  buffer: string;
  meanLevel: number;
  maxLevel: number;
  meanWait: number;
}

export interface RunSummaryKpis {
  windowStart: number;
  windowEnd: number;
  products: RunSummaryProduct[];
  resources: RunSummaryResource[];
  buffers: RunSummaryBuffer[];
  meanWip: number;
  ordersCompleted: number;
  ordersLate: number;
  stockoutEvents: number;
}

export interface RunSummaryMeta {
  seed: number;
  horizonDays: number;
  warmupDays: number;
  eventsProcessed: number;
  /** 16-character lowercase hex. */
  modelHash: string;
  /** 16-character lowercase hex. */
  scenarioHash: string;
  libraryVersion: string;
}

export interface RunSummaryPayload {
  kpis: RunSummaryKpis;
  meta: RunSummaryMeta;
}

export interface SimulationRunResult {
  status: "completed";
  source: SimulationRunSource;
  events: SimulationEvent[];
  /**
   * Parsed trailing `run_summary` record when the stream carried one.
   * Demo runs and pre-U8 backends omit it, so consumers must keep the
   * client-derived fallbacks (`analytics.ts`) for those streams.
   */
  summary?: RunSummaryPayload;
}

export interface SimulationPlaybackState {
  events: SimulationEvent[];
  currentTime: number;
  eventIndex: number;
  isPlaying: boolean;
  speed: number;
}

export const PLAYBACK_SPEEDS = [0.25, 0.5, 1, 2, 4] as const;
export const DEFAULT_PLAYBACK_SPEED = 1;
export const PLAYBACK_TICKS_PER_SECOND = 1;

const EVENT_PAYLOAD_KEYS = {
  order_released: ["order", "product", "quantity"],
  order_completed: ["order", "quantity", "late"],
  order_cancelled: ["order"],
  job_created: ["job", "order", "quantity"],
  job_moved: ["job", "from", "to"],
  step_started: ["job", "step", "resource"],
  step_finished: ["job", "step", "resource", "good", "scrap"],
  step_interrupted: ["id", "step", "resource"],
  resource_failed: ["resource"],
  resource_repaired: ["resource"],
  resource_shift: ["resource", "on_shift"],
  stock_changed: ["buffer", "item", "delta", "level"],
  stock_out: ["buffer", "item", "shortfall"],
  day_snapshot: ["buffers", "resources", "jobs"],
  run_summary: ["kpis", "meta"],
} as const;

const DAY_SNAPSHOT_STATUSES: readonly string[] = [
  "idle",
  "busy",
  "down",
  "off_shift",
];

function isNonNegativeInteger(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

function isValidDaySnapshotPayload(value: Record<string, unknown>): boolean {
  const { buffers, resources, jobs } = value;
  if (!Array.isArray(buffers) || !Array.isArray(resources) || !Array.isArray(jobs)) {
    return false;
  }

  for (const entry of buffers) {
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ["buffer", "item", "quantity"]) ||
      !isString(entry.buffer) ||
      !isString(entry.item) ||
      !isNonNegativeInteger(entry.quantity)
    ) {
      return false;
    }
  }

  for (const entry of resources) {
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ["resource", "status", "current_job"]) ||
      !isString(entry.resource) ||
      typeof entry.status !== "string" ||
      !DAY_SNAPSHOT_STATUSES.includes(entry.status) ||
      !(
        entry.current_job === null ||
        (typeof entry.current_job === "string" && entry.current_job.length > 0)
      ) ||
      // Wire invariant: a busy resource carries its current job; every
      // other status carries null.
      (entry.status === "busy") !== (entry.current_job !== null)
    ) {
      return false;
    }
  }

  for (const entry of jobs) {
    if (
      !isRecord(entry) ||
      !hasExactKeys(entry, ["job", "order", "next_step", "location", "quantity"]) ||
      !isString(entry.job) ||
      // order/next_step may be empty (push-source jobs); any string is accepted.
      typeof entry.order !== "string" ||
      typeof entry.next_step !== "string" ||
      !isString(entry.location) ||
      !isNonNegativeInteger(entry.quantity)
    ) {
      return false;
    }
  }

  return true;
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isLowerHex16(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{16}$/.test(value);
}

function isValidRunSummaryProduct(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "product",
      "completed",
      "throughputPerTick",
      "meanCycleTime",
      "p95CycleTime",
    ]) &&
    isString(value.product) &&
    isNonNegativeInteger(value.completed) &&
    isNonNegativeNumber(value.throughputPerTick) &&
    isNonNegativeNumber(value.meanCycleTime) &&
    isNonNegativeNumber(value.p95CycleTime)
  );
}

function isValidRunSummaryResource(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, [
      "resource",
      "utilization",
      "downtimeFraction",
      "jobsProcessed",
    ]) &&
    isString(value.resource) &&
    isNonNegativeNumber(value.utilization) &&
    value.utilization <= 1 &&
    isNonNegativeNumber(value.downtimeFraction) &&
    value.downtimeFraction <= 1 &&
    isNonNegativeInteger(value.jobsProcessed)
  );
}

function isValidRunSummaryBuffer(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["buffer", "meanLevel", "maxLevel", "meanWait"]) &&
    isString(value.buffer) &&
    isNonNegativeNumber(value.meanLevel) &&
    isNonNegativeInteger(value.maxLevel) &&
    isNonNegativeNumber(value.meanWait)
  );
}

function isValidRunSummaryKpis(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "windowStart",
      "windowEnd",
      "products",
      "resources",
      "buffers",
      "meanWip",
      "ordersCompleted",
      "ordersLate",
      "stockoutEvents",
    ])
  ) {
    return false;
  }
  const windowStart = value.windowStart;
  const windowEnd = value.windowEnd;
  if (
    !isNonNegativeInteger(windowStart) ||
    !isNonNegativeInteger(windowEnd) ||
    windowEnd < windowStart
  ) {
    return false;
  }
  if (!isNonNegativeNumber(value.meanWip)) {
    return false;
  }
  for (const key of ["ordersCompleted", "ordersLate", "stockoutEvents"] as const) {
    if (!isNonNegativeInteger(value[key])) {
      return false;
    }
  }
  return (
    Array.isArray(value.products) &&
    value.products.every(isValidRunSummaryProduct) &&
    Array.isArray(value.resources) &&
    value.resources.every(isValidRunSummaryResource) &&
    Array.isArray(value.buffers) &&
    value.buffers.every(isValidRunSummaryBuffer)
  );
}

function isValidRunSummaryMeta(value: unknown): boolean {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "seed",
      "horizonDays",
      "warmupDays",
      "eventsProcessed",
      "modelHash",
      "scenarioHash",
      "libraryVersion",
    ])
  ) {
    return false;
  }
  const horizonDays = value.horizonDays;
  const warmupDays = value.warmupDays;
  if (
    !isNonNegativeInteger(value.seed) ||
    !isNonNegativeInteger(horizonDays) ||
    horizonDays < 1 ||
    !isNonNegativeInteger(warmupDays) ||
    warmupDays >= horizonDays ||
    !isNonNegativeInteger(value.eventsProcessed) ||
    !isLowerHex16(value.modelHash) ||
    !isLowerHex16(value.scenarioHash) ||
    !isString(value.libraryVersion)
  ) {
    return false;
  }
  return true;
}

function isValidRunSummaryPayload(value: unknown): boolean {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["kpis", "meta"]) &&
    isValidRunSummaryKpis(value.kpis) &&
    isValidRunSummaryMeta(value.meta)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return (
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isValidPayload(type: string, value: unknown): boolean {
  if (
    !isRecord(value) ||
    !Object.prototype.hasOwnProperty.call(EVENT_PAYLOAD_KEYS, type)
  ) {
    return false;
  }

  const keys = EVENT_PAYLOAD_KEYS[type as keyof typeof EVENT_PAYLOAD_KEYS];
  if (!hasExactKeys(value, keys)) {
    return false;
  }

  if (type === "day_snapshot") {
    return isValidDaySnapshotPayload(value);
  }

  if (type === "run_summary") {
    return isValidRunSummaryPayload(value);
  }

  return keys.every((key) => {
    const field = value[key];
    if (key === "late" || key === "on_shift") {
      return typeof field === "boolean";
    }
    if (
      key === "quantity" ||
      key === "good" ||
      key === "scrap" ||
      key === "delta" ||
      key === "level" ||
      key === "shortfall"
    ) {
      return isInteger(field);
    }
    return isString(field);
  });
}

export function isSimulationEvent(value: unknown): value is SimulationEvent {
  return (
    isRecord(value) &&
    hasExactKeys(value, ["seq", "time", "type", "payload"]) &&
    isInteger(value.seq) &&
    value.seq >= 0 &&
    isInteger(value.time) &&
    typeof value.type === "string" &&
    isValidPayload(value.type, value.payload)
  );
}

export function parseSimulationRunResult(
  value: unknown,
): SimulationRunResult {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["status", "source", "events"]) ||
    value.status !== "completed" ||
    (value.source !== "simulator" && value.source !== "demo") ||
    !Array.isArray(value.events) ||
    !value.events.every(isSimulationEvent)
  ) {
    throw new Error("Run endpoint returned an invalid response.");
  }

  assertOrderedEvents(value.events);
  assertRunSummaryPlacement(value.events);

  const last = value.events[value.events.length - 1];
  const summary =
    last?.type === "run_summary" ? last.payload : undefined;
  return {
    status: "completed",
    source: value.source,
    events: [...value.events],
    ...(summary ? { summary } : {}),
  };
}

export function createPlaybackState(
  events: readonly SimulationEvent[],
): SimulationPlaybackState {
  assertOrderedEvents(events);
  const firstTime = Math.min(0, events[0]?.time ?? 0);
  return {
    events: [...events],
    currentTime: firstTime,
    eventIndex: getEventIndex(events, firstTime),
    isPlaying: false,
    speed: DEFAULT_PLAYBACK_SPEED,
  };
}

export function getPlaybackStartTime(
  state: SimulationPlaybackState,
): number {
  return Math.min(0, state.events[0]?.time ?? 0);
}

export function getPlaybackEndTime(
  state: SimulationPlaybackState,
): number {
  return state.events[state.events.length - 1]?.time ?? 0;
}

export function seekPlayback(
  state: SimulationPlaybackState,
  time: number,
): SimulationPlaybackState {
  if (!Number.isFinite(time)) {
    throw new RangeError("Playback time must be finite.");
  }
  const start = getPlaybackStartTime(state);
  const end = getPlaybackEndTime(state);
  const currentTime = Math.min(end, Math.max(start, time));
  return {
    ...state,
    currentTime,
    eventIndex: getEventIndex(state.events, currentTime),
    isPlaying: false,
  };
}

export function setPlaybackPlaying(
  state: SimulationPlaybackState,
  isPlaying: boolean,
): SimulationPlaybackState {
  if (state.events.length === 0) {
    return { ...state, isPlaying: false };
  }
  if (isPlaying && state.currentTime >= getPlaybackEndTime(state)) {
    const restarted = seekPlayback(state, getPlaybackStartTime(state));
    return { ...restarted, isPlaying: true };
  }
  return { ...state, isPlaying };
}

export function setPlaybackSpeed(
  state: SimulationPlaybackState,
  speed: number,
): SimulationPlaybackState {
  if (!PLAYBACK_SPEEDS.some((availableSpeed) => availableSpeed === speed)) {
    throw new RangeError(`Unsupported playback speed: ${speed}`);
  }
  return { ...state, speed };
}

export function advancePlayback(
  state: SimulationPlaybackState,
  elapsedMilliseconds: number,
): SimulationPlaybackState {
  if (!state.isPlaying || state.events.length === 0) {
    return state;
  }
  if (!Number.isFinite(elapsedMilliseconds) || elapsedMilliseconds <= 0) {
    return state;
  }

  const end = getPlaybackEndTime(state);
  const currentTime = Math.min(
    end,
    state.currentTime +
      (elapsedMilliseconds / 1000) *
        PLAYBACK_TICKS_PER_SECOND *
        state.speed,
  );
  const finished = currentTime >= end;
  return {
    ...state,
    currentTime,
    eventIndex: getEventIndex(state.events, currentTime),
    isPlaying: finished ? false : state.isPlaying,
  };
}

// Single-entry memo keyed on (events identity, eventIndex): repeated
// renders at the same playback position reuse the slice instead of
// copying the prefix array every render. Only the latest slice per events
// array is retained, so seeking across many positions cannot accumulate
// a prefix copy for every index. The defensive array copies in
// parseSimulationRunResult/createPlaybackState above are intentionally
// kept: they isolate results from caller-held arrays and give each run a
// fresh events identity that anchors the caches in daily-state.ts.
const playedEventsByEvents = new WeakMap<
  SimulationEvent[],
  { eventIndex: number; played: SimulationEvent[] }
>();

export function getPlayedEvents(
  state: SimulationPlaybackState,
): SimulationEvent[] {
  const cached = playedEventsByEvents.get(state.events);
  if (cached && cached.eventIndex === state.eventIndex) {
    return cached.played;
  }
  const played = state.events.slice(0, state.eventIndex);
  playedEventsByEvents.set(state.events, {
    eventIndex: state.eventIndex,
    played,
  });
  return played;
}

function getEventIndex(
  events: readonly SimulationEvent[],
  time: number,
): number {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (events[middle].time <= time) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

/**
 * Mirror of the held Go stream rule: a run may carry at most one
 * `run_summary` record and it must be the final record. An absent summary
 * is valid (demo runs and pre-U8 backends).
 */
function assertRunSummaryPlacement(
  events: readonly SimulationEvent[],
): void {
  const summaryIndexes = events.flatMap((event, index) =>
    event.type === "run_summary" ? [index] : [],
  );
  if (summaryIndexes.length > 1) {
    throw new Error("Simulation stream may contain only one run_summary.");
  }
  if (
    summaryIndexes.length === 1 &&
    summaryIndexes[0] !== events.length - 1
  ) {
    throw new Error("run_summary must be the final simulation event.");
  }
}

function assertOrderedEvents(events: readonly SimulationEvent[]): void {
  for (let index = 1; index < events.length; index += 1) {
    if (events[index].seq <= events[index - 1].seq) {
      throw new Error("Simulation events must be ordered by sequence.");
    }
    if (events[index].time < events[index - 1].time) {
      throw new Error("Simulation events must be ordered by time.");
    }
  }
}

export function parseSimulationEventStream(output: string): SimulationEvent[] {
  const events: SimulationEvent[] = [];
  let previousSequence = -1;

  for (const [index, line] of output.split(/\r?\n/).entries()) {
    if (line.trim() === "") {
      continue;
    }

    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      throw new Error(
        `Simulator CLI emitted invalid NDJSON on line ${index + 1}.`,
      );
    }

    if (!isSimulationEvent(value)) {
      throw new Error(
        `Simulator CLI emitted an invalid event on line ${index + 1}.`,
      );
    }
    if (value.seq <= previousSequence) {
      throw new Error(
        `Simulator CLI event sequence is not increasing on line ${index + 1}.`,
      );
    }

    previousSequence = value.seq;
    events.push(value);
  }

  assertRunSummaryPlacement(events);
  return events;
}
