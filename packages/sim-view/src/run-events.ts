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
    >;

export interface SimulationRunResult {
  status: "completed";
  events: SimulationEvent[];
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
export const PLAYBACK_TICKS_PER_SECOND = 10;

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
} as const;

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
    !hasExactKeys(value, ["status", "events"]) ||
    value.status !== "completed" ||
    !Array.isArray(value.events) ||
    !value.events.every(isSimulationEvent)
  ) {
    throw new Error("Run endpoint returned an invalid response.");
  }

  assertOrderedEvents(value.events);

  return {
    status: "completed",
    events: [...value.events],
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

export function getPlayedEvents(
  state: SimulationPlaybackState,
): SimulationEvent[] {
  return state.events.slice(0, state.eventIndex);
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

  return events;
}
