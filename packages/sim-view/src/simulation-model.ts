import { GRID_CELLS_PER_AXIS, type GridPosition } from "./grid";
import { pointToPosition, type Grid, type GridPoint } from "./grid";

export interface SimulationBlock extends GridPosition {
  id: string;
  config: SimulationBlockConfig;
}

export interface SimulationBlockConfig {
  name: string;
  capacityPerMinute: number;
  enabled: boolean;
  parts: FactoryPart[];
}

export const FACTORY_PART_TYPES = [
  "source",
  "processor",
  "buffer",
  "sink",
] as const;

export type FactoryPartType = (typeof FACTORY_PART_TYPES)[number];

export type FactoryPart =
  | {
      type: "source";
      item: string;
      quantityPerCycle: number;
      intervalTicks: number;
    }
  | {
      type: "processor";
      inputItem: string;
      outputItem: string;
      processingTicks: number;
      scrapPercent: number;
    }
  | {
      type: "buffer";
      item: string;
      capacity: number;
      initialStock: number;
    }
  | {
      type: "sink";
      item: string;
      quantityPerCycle: number;
    };

export interface PartTemplate {
  id: string;
  name: string;
  part: FactoryPart;
}

export function createFactoryPart(type: FactoryPartType): FactoryPart {
  switch (type) {
    case "source":
      return {
        type,
        item: "raw-material",
        quantityPerCycle: 1,
        intervalTicks: 10,
      };
    case "processor":
      return {
        type,
        inputItem: "raw-material",
        outputItem: "widget",
        processingTicks: 5,
        scrapPercent: 0,
      };
    case "buffer":
      return { type, item: "widget", capacity: 100, initialStock: 0 };
    case "sink":
      return { type, item: "widget", quantityPerCycle: 1 };
  }
}

export function areFactoryPartsValid(parts: readonly FactoryPart[]): boolean {
  return (
    new Set(parts.map((part) => part.type)).size === parts.length &&
    parts.every(isFactoryPartValid)
  );
}

export function isFactoryPartValid(value: unknown): value is FactoryPart {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const part = value as Record<string, unknown>;
  const nonEmptyString = (field: unknown) =>
    typeof field === "string" && field.trim().length > 0;
  const positiveInteger = (field: unknown) =>
    typeof field === "number" && Number.isSafeInteger(field) && field > 0;
  const nonNegativeInteger = (field: unknown) =>
    typeof field === "number" && Number.isSafeInteger(field) && field >= 0;

  switch (part.type) {
    case "source":
      return (
        nonEmptyString(part.item) &&
        positiveInteger(part.quantityPerCycle) &&
        positiveInteger(part.intervalTicks)
      );
    case "processor":
      return (
        nonEmptyString(part.inputItem) &&
        nonEmptyString(part.outputItem) &&
        part.inputItem !== part.outputItem &&
        positiveInteger(part.processingTicks) &&
        typeof part.scrapPercent === "number" &&
        Number.isFinite(part.scrapPercent) &&
        part.scrapPercent >= 0 &&
        part.scrapPercent <= 100
      );
    case "buffer":
      return (
        nonEmptyString(part.item) &&
        positiveInteger(part.capacity) &&
        nonNegativeInteger(part.initialStock) &&
        typeof part.capacity === "number" &&
        typeof part.initialStock === "number" &&
        part.initialStock <= part.capacity
      );
    case "sink":
      return (
        nonEmptyString(part.item) && positiveInteger(part.quantityPerCycle)
      );
    default:
      return false;
  }
}

const DEFAULT_HORIZON_DAYS = 365;

/**
 * One field-specific schedule problem. `field` is a dotted path rooted at
 * the schedule object (`horizonDays`, `orders.0.item`,
 * `calendars.block-1.windows.0`) so surfaces can place the message next to
 * the input that caused it.
 */
export interface ScheduleFieldError {
  field: string;
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}

function isSafeInteger(field: unknown): field is number {
  return typeof field === "number" && Number.isSafeInteger(field);
}

function isNonEmptyString(field: unknown): field is string {
  return typeof field === "string" && field.trim().length > 0;
}

/**
 * Structured schedule validation, sharing the same bounds as the Go API
 * and CLI (KTD9): every top-level field is optional and absent fields take
 * defaults (horizonDays 365, warmupDays 0, seed 1), so warmupDays and order
 * releaseDays are checked against the effective horizon. Unknown keys at
 * any level are rejected. When `blockIds` is given, every calendar blockId
 * must reference a known block.
 */
export function getScheduleErrors(
  value: unknown,
  blockIds?: ReadonlySet<string> | readonly string[],
): ScheduleFieldError[] {
  const errors: ScheduleFieldError[] = [];
  if (!isRecord(value)) {
    return [
      {
        field: "",
        message: "The simulation schedule must be an object.",
      },
    ];
  }
  const schedule = value;

  if (
    !hasOnlyKeys(schedule, [
      "horizonDays",
      "warmupDays",
      "seed",
      "orders",
      "calendars",
    ])
  ) {
    errors.push({
      field: "",
      message:
        "The simulation schedule contains an unsupported field; use horizon days, warmup days, seed, orders, and calendars.",
    });
  }

  let horizonDays = DEFAULT_HORIZON_DAYS;
  const horizonRaw = schedule.horizonDays;
  if (horizonRaw !== undefined) {
    if (!isSafeInteger(horizonRaw) || horizonRaw < 1) {
      errors.push({
        field: "horizonDays",
        message:
          "Horizon days must be a whole number of at least 1 (or blank for the 365-day default).",
      });
    } else {
      horizonDays = horizonRaw;
    }
  }
  const warmupRaw = schedule.warmupDays;
  if (warmupRaw !== undefined) {
    if (!isSafeInteger(warmupRaw) || warmupRaw < 0) {
      errors.push({
        field: "warmupDays",
        message:
          "Warmup days must be a whole number of at least 0 (or blank for the default).",
      });
    } else if (warmupRaw >= horizonDays) {
      errors.push({
        field: "warmupDays",
        message: `Warmup days must be less than the horizon (${horizonDays} days).`,
      });
    }
  }
  if (
    schedule.seed !== undefined &&
    (!isSafeInteger(schedule.seed) || schedule.seed < 0)
  ) {
    errors.push({
      field: "seed",
      message:
        "Seed must be a non-negative whole number (or blank for the default).",
    });
  }

  if (schedule.orders !== undefined) {
    if (!Array.isArray(schedule.orders)) {
      errors.push({
        field: "orders",
        message: "Orders must be a list.",
      });
    } else {
      const orderIds = new Set<string>();
      schedule.orders.forEach((rawOrder, index) => {
        if (!isRecord(rawOrder)) {
          errors.push({
            field: `orders.${index}`,
            message: `Order ${index + 1} must be an order object.`,
          });
          return;
        }
        const order = rawOrder;
        const label = isNonEmptyString(order.id)
          ? `"${order.id}"`
          : `#${index + 1}`;
        if (
          !hasOnlyKeys(order, [
            "id",
            "item",
            "quantity",
            "releaseDay",
            "dueDay",
            "priority",
          ])
        ) {
          errors.push({
            field: `orders.${index}`,
            message: `Order ${label} contains an unsupported field.`,
          });
        }
        if (!isNonEmptyString(order.id)) {
          errors.push({
            field: `orders.${index}.id`,
            message: `Order ${label} needs a non-empty id.`,
          });
        } else if (orderIds.has(order.id)) {
          errors.push({
            field: `orders.${index}.id`,
            message: `Order id "${order.id}" is used more than once.`,
          });
        } else {
          orderIds.add(order.id);
        }
        if (!isNonEmptyString(order.item)) {
          errors.push({
            field: `orders.${index}.item`,
            message: `Order ${label} needs a non-empty item.`,
          });
        }
        if (!isSafeInteger(order.quantity) || order.quantity < 1) {
          errors.push({
            field: `orders.${index}.quantity`,
            message: `Order ${label} quantity must be a whole number of at least 1.`,
          });
        }
        if (
          !isSafeInteger(order.releaseDay) ||
          order.releaseDay < 0 ||
          order.releaseDay >= horizonDays
        ) {
          errors.push({
            field: `orders.${index}.releaseDay`,
            message: `Order ${label} release day must be a whole number between 0 and ${horizonDays - 1}.`,
          });
        }
        if (
          order.dueDay !== undefined &&
          (!isSafeInteger(order.dueDay) ||
            !isSafeInteger(order.releaseDay) ||
            order.dueDay < order.releaseDay)
        ) {
          errors.push({
            field: `orders.${index}.dueDay`,
            message: `Order ${label} due day must be a whole number on or after its release day.`,
          });
        }
        if (order.priority !== undefined && !isSafeInteger(order.priority)) {
          errors.push({
            field: `orders.${index}.priority`,
            message: `Order ${label} priority must be a whole number.`,
          });
        }
      });
    }
  }

  if (schedule.calendars !== undefined) {
    if (!Array.isArray(schedule.calendars)) {
      errors.push({
        field: "calendars",
        message: "Working-days calendars must be a list.",
      });
    } else {
      const knownBlockIds =
        blockIds === undefined
          ? undefined
          : blockIds instanceof Set
            ? blockIds
            : new Set(blockIds);
      const calendarBlockIds = new Set<string>();
      schedule.calendars.forEach((rawCalendar, index) => {
        if (!isRecord(rawCalendar)) {
          errors.push({
            field: `calendars.${index}`,
            message: `Calendar ${index + 1} must be a calendar object.`,
          });
          return;
        }
        const calendar = rawCalendar;
        const blockId = isNonEmptyString(calendar.blockId)
          ? calendar.blockId
          : undefined;
        const label = blockId ? `block "${blockId}"` : `calendar ${index + 1}`;
        if (
          !hasOnlyKeys(calendar, ["blockId", "periodDays", "windows"])
        ) {
          errors.push({
            field: `calendars.${index}`,
            message: `The calendar for ${label} contains an unsupported field.`,
          });
        }
        if (!blockId) {
          errors.push({
            field: `calendars.${index}.blockId`,
            message: "A working-days calendar is missing its block id.",
          });
        } else if (calendarBlockIds.has(blockId)) {
          errors.push({
            field: `calendars.${index}.blockId`,
            message: `Block "${blockId}" has more than one working-days calendar.`,
          });
        } else {
          calendarBlockIds.add(blockId);
          if (knownBlockIds !== undefined && !knownBlockIds.has(blockId)) {
            errors.push({
              field: `calendars.${index}.blockId`,
              message: `The working-days calendar references block "${blockId}", which is not on the grid.`,
            });
          }
        }

        if (!isSafeInteger(calendar.periodDays) || calendar.periodDays < 1) {
          errors.push({
            field: `calendars.${index}.periodDays`,
            message: `The calendar for ${label} needs a whole-number period of at least 1 day.`,
          });
        }
        if (!Array.isArray(calendar.windows)) {
          errors.push({
            field: `calendars.${index}.windows`,
            message: `The calendar for ${label} must list its windows (an empty list means no working days).`,
          });
          return;
        }
        const periodDays = isSafeInteger(calendar.periodDays)
          ? calendar.periodDays
          : undefined;
        calendar.windows.forEach((rawWindow, windowIndex) => {
          if (!isRecord(rawWindow)) {
            errors.push({
              field: `calendars.${index}.windows.${windowIndex}`,
              message: `The calendar for ${label} window ${windowIndex + 1} must be a window object.`,
            });
            return;
          }
          const window = rawWindow;
          const startDay = window.startDay;
          const endDay = window.endDay;
          if (!hasOnlyKeys(window, ["startDay", "endDay"])) {
            errors.push({
              field: `calendars.${index}.windows.${windowIndex}`,
              message: `The calendar for ${label} window ${windowIndex + 1} contains an unsupported field.`,
            });
          }
          if (
            !isSafeInteger(startDay) ||
            !isSafeInteger(endDay) ||
            startDay < 0 ||
            startDay >= endDay ||
            (periodDays !== undefined && endDay > periodDays)
          ) {
            errors.push({
              field: `calendars.${index}.windows.${windowIndex}`,
              message:
                periodDays !== undefined
                  ? `The calendar for ${label} window ${windowIndex + 1} must satisfy 0 <= start day < end day <= period (${periodDays} days).`
                  : `The calendar for ${label} window ${windowIndex + 1} must satisfy 0 <= start day < end day.`,
            });
          }
        });
      });
    }
  }

  return errors;
}

/**
 * Boolean compatibility wrapper around {@link getScheduleErrors}; existing
 * callers and tests keep using the type predicate.
 */
export function isScheduleValid(
  value: unknown,
  blockIds?: ReadonlySet<string> | readonly string[],
): value is SimulationSchedule {
  return getScheduleErrors(value, blockIds).length === 0;
}

/** Formats structured schedule errors for the save/run preflight banner. */
export function formatScheduleErrors(
  errors: readonly ScheduleFieldError[],
): string {
  if (errors.length === 0) {
    return "Simulation schedule is valid.";
  }
  const messages = Array.from(
    new Set(errors.map((error) => error.message)),
  );
  return `Simulation schedule is invalid: ${messages.join(" ")}`;
}

/**
 * Text-backed numeric schedule field parsing shared by the schedule surface
 * and its tests: blank means "omit the field and use the backend default"
 * (never `Number("") === 0`). Invalid text and out-of-range integers return
 * a field error instead of a number.
 */
export function parseScheduleNumberField(
  field: "horizonDays" | "warmupDays" | "seed",
  raw: string,
): { value: number | undefined; error: string | null } {
  const text = raw.trim();
  if (text.length === 0) {
    return { value: undefined, error: null };
  }
  const value = Number(text);
  if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value)) {
    const label =
      field === "horizonDays"
        ? "Horizon days"
        : field === "warmupDays"
          ? "Warmup days"
          : "Seed";
    return {
      value: undefined,
      error: `${label} must be a whole number, or blank to use the default.`,
    };
  }
  if (field === "horizonDays" && value < 1) {
    return {
      value: undefined,
      error: "Horizon days must be at least 1, or blank for the default.",
    };
  }
  if ((field === "warmupDays" || field === "seed") && value < 0) {
    return {
      value: undefined,
      error: `${field === "warmupDays" ? "Warmup days" : "Seed"} must be 0 or more, or blank for the default.`,
    };
  }
  return { value, error: null };
}

export interface SimulationWire {
  id: string;
  from: string;
  to: string;
  delayTicks: number;
}

export interface ScheduleOrder {
  id: string;
  item: string;
  quantity: number;
  releaseDay: number;
  dueDay?: number;
  priority?: number;
}

export interface ScheduleCalendarWindow {
  startDay: number;
  endDay: number;
}

export interface ScheduleCalendar {
  blockId: string;
  periodDays: number;
  windows: ScheduleCalendarWindow[];
}

export interface SimulationSchedule {
  horizonDays?: number;
  warmupDays?: number;
  seed?: number;
  orders: ScheduleOrder[];
  calendars: ScheduleCalendar[];
}

export interface SimulationModel {
  blocks: SimulationBlock[];
  wires: SimulationWire[];
  schedule?: SimulationSchedule;
}

export function createEmptySchedule(): SimulationSchedule {
  return { orders: [], calendars: [] };
}

/**
 * Replaces (or removes, when passed `undefined`) the model schedule. Every
 * schedule edit funnels through here so the whole-model history entry
 * captures model and schedule together.
 */
export function replaceSchedule(
  model: SimulationModel,
  schedule: SimulationSchedule | undefined,
): SimulationModel {
  if (schedule === undefined) {
    if (model.schedule === undefined) {
      return model;
    }
    const { schedule: _removed, ...rest } = model;
    return rest;
  }
  return { ...model, schedule };
}

/** Sets or clears one optional numeric schedule field (undefined = omit). */
export function updateScheduleField(
  model: SimulationModel,
  field: "horizonDays" | "warmupDays" | "seed",
  value: number | undefined,
): SimulationModel {
  const schedule = model.schedule ?? createEmptySchedule();
  if (schedule[field] === value) {
    return model;
  }
  const next: SimulationSchedule = { ...schedule };
  switch (field) {
    case "horizonDays":
      if (value === undefined) delete next.horizonDays;
      else next.horizonDays = value;
      break;
    case "warmupDays":
      if (value === undefined) delete next.warmupDays;
      else next.warmupDays = value;
      break;
    case "seed":
      if (value === undefined) delete next.seed;
      else next.seed = value;
      break;
  }
  return { ...model, schedule: next };
}

export function setScheduleHorizon(
  model: SimulationModel,
  value: number | undefined,
): SimulationModel {
  return updateScheduleField(model, "horizonDays", value);
}

export function setScheduleWarmup(
  model: SimulationModel,
  value: number | undefined,
): SimulationModel {
  return updateScheduleField(model, "warmupDays", value);
}

export function setScheduleSeed(
  model: SimulationModel,
  value: number | undefined,
): SimulationModel {
  return updateScheduleField(model, "seed", value);
}

/** Deterministic order ids following the existing `order-<n>` pattern. */
export function createScheduleOrder(
  orders: readonly ScheduleOrder[],
  item = "widget",
): ScheduleOrder {
  const ids = new Set(orders.map((order) => order.id));
  let suffix = orders.length + 1;
  let id = `order-${suffix}`;
  while (ids.has(id)) {
    suffix += 1;
    id = `order-${suffix}`;
  }
  return { id, item, quantity: 1, releaseDay: 0 };
}

export function addScheduleOrder(
  model: SimulationModel,
  order: ScheduleOrder,
): SimulationModel {
  const schedule = model.schedule ?? createEmptySchedule();
  return {
    ...model,
    schedule: { ...schedule, orders: [...schedule.orders, order] },
  };
}

export function updateScheduleOrder(
  model: SimulationModel,
  orderId: string,
  patch: Partial<ScheduleOrder>,
): SimulationModel {
  const schedule = model.schedule;
  if (!schedule?.orders.some((order) => order.id === orderId)) {
    return model;
  }
  return {
    ...model,
    schedule: {
      ...schedule,
      orders: schedule.orders.map((order) => {
        if (order.id !== orderId) {
          return order;
        }
        const next: ScheduleOrder = { ...order };
        if (patch.id !== undefined) next.id = patch.id;
        if (patch.item !== undefined) next.item = patch.item;
        if (patch.quantity !== undefined) next.quantity = patch.quantity;
        if (patch.releaseDay !== undefined) next.releaseDay = patch.releaseDay;
        if ("dueDay" in patch) {
          if (patch.dueDay === undefined) delete next.dueDay;
          else next.dueDay = patch.dueDay;
        }
        if ("priority" in patch) {
          if (patch.priority === undefined) delete next.priority;
          else next.priority = patch.priority;
        }
        return next;
      }),
    },
  };
}

export function removeScheduleOrder(
  model: SimulationModel,
  orderId: string,
): SimulationModel {
  const schedule = model.schedule;
  if (!schedule?.orders.some((order) => order.id === orderId)) {
    return model;
  }
  return {
    ...model,
    schedule: {
      ...schedule,
      orders: schedule.orders.filter((order) => order.id !== orderId),
    },
  };
}

/**
 * Adds, replaces (same blockId), or clears (null) one block's working-days
 * calendar. Block removal is handled by {@link deleteBlock}'s cascade.
 */
export function setScheduleCalendar(
  model: SimulationModel,
  blockId: string,
  calendar: ScheduleCalendar | null,
): SimulationModel {
  const schedule = model.schedule ?? createEmptySchedule();
  const others = schedule.calendars.filter(
    (entry) => entry.blockId !== blockId,
  );
  if (calendar === null && others.length === schedule.calendars.length) {
    return model;
  }
  return {
    ...model,
    schedule: {
      ...schedule,
      calendars: calendar ? [...others, calendar] : others,
    },
  };
}

/**
 * Distinct item names across every block part, sorted for datalist
 * autocomplete on order items. Processor parts contribute both their input
 * and output item.
 */
export function collectPartItems(
  blocks: readonly SimulationBlock[],
): string[] {
  const items = new Set<string>();
  const add = (value: unknown) => {
    if (typeof value === "string" && value.trim().length > 0) {
      items.add(value.trim());
    }
  };
  for (const block of blocks) {
    for (const part of block.config.parts) {
      switch (part.type) {
        case "source":
          add(part.item);
          break;
        case "processor":
          add(part.inputItem);
          add(part.outputItem);
          break;
        case "buffer":
          add(part.item);
          break;
        case "sink":
          add(part.item);
          break;
      }
    }
  }
  return Array.from(items).sort((a, b) => a.localeCompare(b));
}

/**
 * Result envelope for model operations that can be rejected. The value is
 * always the next model (the unchanged model on failure) so callers can
 * commit unconditionally after inspecting `ok`.
 */
export interface OperationSuccess<T> {
  ok: true;
  value: T;
}

export interface OperationFailure<T> {
  ok: false;
  reason: string;
  value: T;
}

export type OperationResult<T> = OperationSuccess<T> | OperationFailure<T>;

function operationSuccess<T>(value: T): OperationSuccess<T> {
  return { ok: true, value };
}

function operationFailure<T>(value: T, reason: string): OperationFailure<T> {
  return { ok: false, reason, value };
}

/**
 * Bounded full-model history: each entry is the complete prior model
 * (schedule included because it lives inside the model), so undo/redo is
 * correct across every mutation kind without per-action inverses.
 * The newest {@link MODEL_HISTORY_LIMIT} states are retained.
 */
export const MODEL_HISTORY_LIMIT = 100;

export interface ModelHistory {
  past: SimulationModel[];
  future: SimulationModel[];
}

export function createModelHistory(): ModelHistory {
  return { past: [], future: [] };
}

/** Records the state before a mutation and invalidates any redo branch. */
export function recordModelHistory(
  history: ModelHistory,
  previous: SimulationModel,
): ModelHistory {
  const past = [...history.past, previous];
  if (past.length > MODEL_HISTORY_LIMIT) {
    past.splice(0, past.length - MODEL_HISTORY_LIMIT);
  }
  return { past, future: [] };
}

export function undoModelHistory(
  history: ModelHistory,
  current: SimulationModel,
): { history: ModelHistory; model: SimulationModel } | null {
  const previous = history.past[history.past.length - 1];
  if (!previous) {
    return null;
  }
  return {
    history: {
      past: history.past.slice(0, -1),
      future: [...history.future, current],
    },
    model: previous,
  };
}

export function redoModelHistory(
  history: ModelHistory,
  current: SimulationModel,
): { history: ModelHistory; model: SimulationModel } | null {
  const next = history.future[history.future.length - 1];
  if (!next) {
    return null;
  }
  const past = [...history.past, current];
  if (past.length > MODEL_HISTORY_LIMIT) {
    past.splice(0, past.length - MODEL_HISTORY_LIMIT);
  }
  return {
    history: { past, future: history.future.slice(0, -1) },
    model: next,
  };
}

export type BlockTemplate = Pick<SimulationBlock, "config"> & {
  id: string;
};

export type BlockType = "source" | "assembler" | "buffer" | "destination";

export type BlockKind = BlockType;

/**
 * Kind-fit mapping used when switching a block's machine type: a machine
 * kind owns exactly one part type. Parts of other types are never dropped;
 * the inspector lists them and lets the user remove them manually.
 */
export const BLOCK_KIND_PART_TYPES: Record<BlockKind, FactoryPartType> = {
  source: "source",
  assembler: "processor",
  buffer: "buffer",
  destination: "sink",
};

export function partTypeForBlockKind(kind: BlockKind): FactoryPartType {
  return BLOCK_KIND_PART_TYPES[kind];
}

export const BLOCK_TYPE_COLORS: Record<
  BlockType | "custom",
  { border: string; background: string; foreground: string }
> = {
  source: {
    border: "#0891B2",
    background: "#CFFAFE",
    foreground: "#155E75",
  },
  assembler: {
    border: "#7C3AED",
    background: "#EDE9FE",
    foreground: "#5B21B6",
  },
  buffer: {
    border: "#D97706",
    background: "#FEF3C7",
    foreground: "#92400E",
  },
  destination: {
    border: "#059669",
    background: "#D1FAE5",
    foreground: "#065F46",
  },
  custom: {
    border: "#64748B",
    background: "#E2E8F0",
    foreground: "#334155",
  },
};

export function getBlockType(config: SimulationBlockConfig): BlockType | "custom" {
  const types = new Set(config.parts.map((part) => part.type));
  if (types.has("source")) return "source";
  if (types.has("processor")) return "assembler";
  if (types.has("buffer")) return "buffer";
  if (types.has("sink")) return "destination";
  return "custom";
}

export function createBlockConfigForType(
  name: string,
  type: BlockType,
): SimulationBlockConfig {
  const partType =
    type === "assembler"
      ? "processor"
      : type === "destination"
        ? "sink"
        : type;
  return {
    name,
    capacityPerMinute: 60,
    enabled: true,
    parts: [createFactoryPart(partType)],
  };
}

export function createSimulationModel(): SimulationModel {
  return { blocks: [], wires: [] };
}

export function createDemoSimulationModel(): SimulationModel {
  return {
    blocks: [
      {
        id: "source",
        column: 54,
        row: 64,
        config: {
          name: "Metal Source",
          capacityPerMinute: 60,
          enabled: true,
          parts: [
            {
              type: "source",
              item: "metal-blank",
              quantityPerCycle: 2,
              intervalTicks: 8,
            },
          ],
        },
      },
      {
        id: "assembler",
        column: 64,
        row: 64,
        config: {
          name: "Assembler",
          capacityPerMinute: 45,
          enabled: true,
          parts: [
            {
              type: "processor",
              inputItem: "metal-blank",
              outputItem: "finished-widget",
              processingTicks: 8,
              scrapPercent: 0,
            },
          ],
        },
      },
      {
        id: "destination",
        column: 74,
        row: 64,
        config: {
          name: "Product Destination",
          capacityPerMinute: 90,
          enabled: true,
          parts: [
            { type: "sink", item: "finished-widget", quantityPerCycle: 1 },
          ],
        },
      },
    ],
    wires: [
      { id: "source-to-assembler", from: "source", to: "assembler", delayTicks: 2 },
      { id: "assembler-to-destination", from: "assembler", to: "destination", delayTicks: 3 },
    ],
  };
}

export function getGridPosition(
  point: GridPoint,
  grid: Grid,
): GridPosition | undefined {
  return pointToPosition(point, grid);
}

export function placeBlock(
  model: SimulationModel,
  id: string,
  position: GridPosition,
  config?: SimulationBlockConfig,
): SimulationModel {
  const validPosition =
    Number.isInteger(position.column) &&
    Number.isInteger(position.row) &&
    position.column >= 0 &&
    position.column < GRID_CELLS_PER_AXIS &&
    position.row >= 0 &&
    position.row < GRID_CELLS_PER_AXIS;

  if (
    !id ||
    !validPosition ||
    model.blocks.some(
      (block) =>
        block.column === position.column && block.row === position.row,
    ) ||
    model.blocks.some((block) => block.id === id)
  ) {
    return model;
  }

  return {
    ...model,
    blocks: [
      ...model.blocks,
      {
        id,
        ...position,
        config: config
          ? { ...config, parts: [...config.parts] }
          : {
              name: `Block ${model.blocks.length + 1}`,
              capacityPerMinute: 60,
              enabled: true,
              parts: [],
            },
      },
    ],
  };
}

export function moveBlock(
  model: SimulationModel,
  blockId: string,
  position: GridPosition,
): SimulationModel {
  const validPosition =
    Number.isInteger(position.column) &&
    Number.isInteger(position.row) &&
    position.column >= 0 &&
    position.column < GRID_CELLS_PER_AXIS &&
    position.row >= 0 &&
    position.row < GRID_CELLS_PER_AXIS;
  const blockIndex = model.blocks.findIndex((block) => block.id === blockId);

  if (
    blockIndex < 0 ||
    !validPosition ||
    model.blocks.some(
      (block) =>
        block.id !== blockId &&
        block.column === position.column &&
        block.row === position.row,
    )
  ) {
    return model;
  }

  const block = model.blocks[blockIndex];
  if (block.column === position.column && block.row === position.row) {
    return model;
  }

  const blocks = [...model.blocks];
  blocks[blockIndex] = { ...block, ...position };
  return { ...model, blocks };
}

/**
 * Deletes a block, its wires, and its working-days calendar in one model
 * operation. The calendar cascade is the fix for the orphan-calendar bug:
 * a deleted block can never leave an invisible schedule reference behind
 * that blocks save/run validation.
 */
export function deleteBlock(
  model: SimulationModel,
  blockId: string,
): SimulationModel {
  if (!model.blocks.some((block) => block.id === blockId)) {
    return model;
  }

  return {
    ...model,
    blocks: model.blocks.filter((block) => block.id !== blockId),
    wires: model.wires.filter(
      (wire) => wire.from !== blockId && wire.to !== blockId,
    ),
    ...(model.schedule
      ? {
          schedule: {
            ...model.schedule,
            calendars: model.schedule.calendars.filter(
              (calendar) => calendar.blockId !== blockId,
            ),
          },
        }
      : {}),
  };
}

/**
 * Clear-grid semantics: blocks, wires, and the schedule (including every
 * calendar) are removed together. The caller keeps the pre-clear model in
 * history, so undo restores both blocks and calendars atomically.
 */
export function clearGrid(model: SimulationModel): SimulationModel {
  if (
    model.blocks.length === 0 &&
    model.wires.length === 0 &&
    model.schedule === undefined
  ) {
    return model;
  }
  return createSimulationModel();
}

export function restoreBlock(
  model: SimulationModel,
  block: SimulationBlock,
  wires: SimulationWire[],
  index = model.blocks.length,
): SimulationModel {
  const validPosition =
    Number.isInteger(block.column) &&
    Number.isInteger(block.row) &&
    block.column >= 0 &&
    block.column < GRID_CELLS_PER_AXIS &&
    block.row >= 0 &&
    block.row < GRID_CELLS_PER_AXIS;
  const blocks = [...model.blocks];
  const wireIds = new Set(model.wires.map((wire) => wire.id));
  const connectionKeys = new Set(
    model.wires.map((wire) =>
      JSON.stringify([wire.from, wire.to].sort()),
    ),
  );

  if (
    !block.id ||
    !validPosition ||
    !Number.isInteger(index) ||
    index < 0 ||
    index > model.blocks.length ||
    model.blocks.some(
      (existing) =>
        existing.id === block.id ||
        (existing.column === block.column && existing.row === block.row),
    )
  ) {
    return model;
  }

  blocks.splice(index, 0, block);

  for (const wire of wires) {
    const connectionKey = JSON.stringify([wire.from, wire.to].sort());
    if (
      !wire.id ||
      wireIds.has(wire.id) ||
      !blocks.some((candidate) => candidate.id === wire.from) ||
      !blocks.some((candidate) => candidate.id === wire.to) ||
      wire.from === wire.to ||
      connectionKeys.has(connectionKey)
    ) {
      return model;
    }
    wireIds.add(wire.id);
    connectionKeys.add(connectionKey);
  }

  return {
    ...model,
    blocks,
    wires: [...model.wires, ...wires],
  };
}

export function updateBlockConfig(
  model: SimulationModel,
  blockId: string,
  updates: Partial<SimulationBlockConfig>,
): SimulationModel {
  const blockIndex = model.blocks.findIndex((block) => block.id === blockId);
  if (blockIndex < 0) {
    return model;
  }

  if (
    updates.name !== undefined &&
    (typeof updates.name !== "string" || updates.name.trim().length === 0)
  ) {
    return model;
  }
  if (
    updates.capacityPerMinute !== undefined &&
    (!Number.isFinite(updates.capacityPerMinute) ||
      updates.capacityPerMinute < 0)
  ) {
    return model;
  }
  if (
    updates.parts !== undefined &&
    (!Array.isArray(updates.parts) || !areFactoryPartsValid(updates.parts))
  ) {
    return model;
  }

  const block = model.blocks[blockIndex];
  const config = { ...block.config, ...updates };
  if (
    config.name === block.config.name &&
    config.capacityPerMinute === block.config.capacityPerMinute &&
    config.enabled === block.config.enabled &&
    config.parts === block.config.parts
  ) {
    return model;
  }

  const blocks = [...model.blocks];
  blocks[blockIndex] = { ...block, config };
  return { ...model, blocks };
}

export function updateWireDelay(
  model: SimulationModel,
  wireId: string,
  delayTicks: number,
): SimulationModel {
  const wireIndex = model.wires.findIndex((wire) => wire.id === wireId);
  if (
    wireIndex < 0 ||
    !Number.isSafeInteger(delayTicks) ||
    delayTicks < 1
  ) {
    return model;
  }
  if (model.wires[wireIndex].delayTicks === delayTicks) {
    return model;
  }
  const wires = [...model.wires];
  wires[wireIndex] = { ...wires[wireIndex], delayTicks };
  return { ...model, wires };
}

export function connectBlocks(
  model: SimulationModel,
  id: string,
  from: string,
  to: string,
): SimulationModel {
  const hasBothBlocks =
    model.blocks.some((block) => block.id === from) &&
    model.blocks.some((block) => block.id === to);
  const alreadyConnected = model.wires.some(
    (wire) =>
      (wire.from === from && wire.to === to) ||
      (wire.from === to && wire.to === from),
  );

  if (
    !id ||
    from === to ||
    !hasBothBlocks ||
    alreadyConnected ||
    model.wires.some((wire) => wire.id === id)
  ) {
    return model;
  }

  return {
    ...model,
    wires: [...model.wires, { id, from, to, delayTicks: 1 }],
  };
}

export function reverseWire(
  model: SimulationModel,
  wireId: string,
): SimulationModel {
  const wireIndex = model.wires.findIndex((wire) => wire.id === wireId);
  if (wireIndex < 0) {
    return model;
  }

  const wires = [...model.wires];
  const wire = wires[wireIndex];
  wires[wireIndex] = { ...wire, from: wire.to, to: wire.from };
  return { ...model, wires };
}

export function deleteWire(
  model: SimulationModel,
  wireId: string,
): SimulationModel {
  if (!model.wires.some((wire) => wire.id === wireId)) {
    return model;
  }

  return {
    ...model,
    wires: model.wires.filter((wire) => wire.id !== wireId),
  };
}

function isPositionInsideGrid(position: GridPosition): boolean {
  return (
    Number.isInteger(position.column) &&
    Number.isInteger(position.row) &&
    position.column >= 0 &&
    position.column < GRID_CELLS_PER_AXIS &&
    position.row >= 0 &&
    position.row < GRID_CELLS_PER_AXIS
  );
}

function occupiedCellReason(
  model: SimulationModel,
  position: GridPosition,
  ignoredBlockId?: string,
): string | null {
  const occupant = model.blocks.find(
    (block) =>
      block.id !== ignoredBlockId &&
      block.column === position.column &&
      block.row === position.row,
  );
  if (!occupant) {
    return null;
  }
  return `Cell (${position.column}, ${position.row}) is already occupied by "${occupant.config.name}".`;
}

/** Placement variant that reports why a placement was rejected. */
export function tryPlaceBlock(
  model: SimulationModel,
  id: string,
  position: GridPosition,
  config?: SimulationBlockConfig,
): OperationResult<SimulationModel> {
  if (id.trim().length === 0) {
    return operationFailure(model, "A block id is required.");
  }
  if (!isPositionInsideGrid(position)) {
    return operationFailure(
      model,
      `Position (${position.column}, ${position.row}) is outside the 0-${GRID_CELLS_PER_AXIS - 1} grid.`,
    );
  }
  if (model.blocks.some((block) => block.id === id)) {
    return operationFailure(model, `A block with id "${id}" already exists.`);
  }
  const occupancy = occupiedCellReason(model, position);
  if (occupancy) {
    return operationFailure(model, occupancy);
  }
  return operationSuccess(placeBlock(model, id, position, config));
}

/** Move variant that reports an occupied cell or out-of-grid target. */
export function tryMoveBlock(
  model: SimulationModel,
  blockId: string,
  position: GridPosition,
): OperationResult<SimulationModel> {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    return operationFailure(model, `Block "${blockId}" was not found.`);
  }
  if (!isPositionInsideGrid(position)) {
    return operationFailure(
      model,
      `Position (${position.column}, ${position.row}) is outside the 0-${GRID_CELLS_PER_AXIS - 1} grid.`,
    );
  }
  const occupancy = occupiedCellReason(model, position, blockId);
  if (occupancy) {
    return operationFailure(model, occupancy);
  }
  return operationSuccess(moveBlock(model, blockId, position));
}

/**
 * Connection variant that reports self/duplicate/unknown-endpoint
 * rejections. Duplicate detection is an unordered pair, matching the
 * existing connectBlocks rule.
 */
export function tryConnectBlocks(
  model: SimulationModel,
  id: string,
  from: string,
  to: string,
): OperationResult<SimulationModel> {
  if (id.trim().length === 0) {
    return operationFailure(model, "A connection id is required.");
  }
  if (model.wires.some((wire) => wire.id === id)) {
    return operationFailure(model, `A connection with id "${id}" already exists.`);
  }
  if (!model.blocks.some((block) => block.id === from)) {
    return operationFailure(model, `Connection source "${from}" is not a block on the grid.`);
  }
  if (!model.blocks.some((block) => block.id === to)) {
    return operationFailure(model, `Connection target "${to}" is not a block on the grid.`);
  }
  if (from === to) {
    return operationFailure(model, "A block cannot be connected to itself.");
  }
  const duplicate = model.wires.find(
    (wire) =>
      (wire.from === from && wire.to === to) ||
      (wire.from === to && wire.to === from),
  );
  if (duplicate) {
    const source = model.blocks.find((block) => block.id === duplicate.from);
    const target = model.blocks.find((block) => block.id === duplicate.to);
    return operationFailure(
      model,
      `A connection between "${source?.config.name ?? duplicate.from}" and "${target?.config.name ?? duplicate.to}" already exists.`,
    );
  }
  return operationSuccess(connectBlocks(model, id, from, to));
}

/**
 * Rewires one endpoint of an existing connection, re-validating the
 * endpoint pair (known blocks, no self-link, no duplicate unordered pair).
 */
export function updateWireEndpoints(
  model: SimulationModel,
  wireId: string,
  endpoints: { from?: string; to?: string },
): OperationResult<SimulationModel> {
  const wireIndex = model.wires.findIndex((wire) => wire.id === wireId);
  if (wireIndex < 0) {
    return operationFailure(model, `Connection "${wireId}" was not found.`);
  }
  const wire = model.wires[wireIndex];
  const from = endpoints.from ?? wire.from;
  const to = endpoints.to ?? wire.to;
  if (!model.blocks.some((block) => block.id === from)) {
    return operationFailure(model, `Connection source "${from}" is not a block on the grid.`);
  }
  if (!model.blocks.some((block) => block.id === to)) {
    return operationFailure(model, `Connection target "${to}" is not a block on the grid.`);
  }
  if (from === to) {
    return operationFailure(model, "A connection cannot start and end at the same block.");
  }
  const duplicate = model.wires.find(
    (candidate) =>
      candidate.id !== wireId &&
      ((candidate.from === from && candidate.to === to) ||
        (candidate.from === to && candidate.to === from)),
  );
  if (duplicate) {
    return operationFailure(
      model,
      `A connection between "${from}" and "${to}" already exists.`,
    );
  }
  if (from === wire.from && to === wire.to) {
    return operationSuccess(model);
  }
  const wires = [...model.wires];
  wires[wireIndex] = { ...wire, from, to };
  return operationSuccess({ ...model, wires });
}

/** Human-readable reason a part would be rejected, or null when valid. */
export function factoryPartError(value: unknown): string | null {
  if (isFactoryPartValid(value)) {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return "A part must be a source, processor, buffer, or sink configuration.";
  }
  const type = (value as { type?: unknown }).type;
  switch (type) {
    case "source":
      return "Source parts need a non-empty item name, a positive whole-number quantity per cycle, and positive whole-number interval ticks.";
    case "processor":
      return "Processor parts need non-empty input and output item names that differ, positive whole-number processing ticks, and a scrap percentage between 0 and 100.";
    case "buffer":
      return "Buffer parts need a non-empty item name, a positive whole-number capacity, and an initial stock between 0 and the capacity.";
    case "sink":
      return "Sink parts need a non-empty item name and a positive whole-number quantity per cycle.";
    default:
      return "Unknown part type; choose source, processor, buffer, or sink.";
  }
}

/**
 * Adds or replaces the part of the same type on an assigned block. This is
 * the in-place edit path: no named part template is created or modified.
 */
export function upsertBlockPart(
  model: SimulationModel,
  blockId: string,
  part: FactoryPart,
): OperationResult<SimulationModel> {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    return operationFailure(model, `Block "${blockId}" was not found.`);
  }
  const reason = factoryPartError(part);
  if (reason) {
    return operationFailure(model, reason);
  }
  const existingIndex = block.config.parts.findIndex(
    (existing) => existing.type === part.type,
  );
  const parts =
    existingIndex >= 0
      ? block.config.parts.map((existing, index) =>
          index === existingIndex ? part : existing,
        )
      : [...block.config.parts, part];
  return operationSuccess(updateBlockConfig(model, blockId, { parts }));
}

export function removeBlockPart(
  model: SimulationModel,
  blockId: string,
  type: FactoryPartType,
): SimulationModel {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block || !block.config.parts.some((part) => part.type === type)) {
    return model;
  }
  return updateBlockConfig(model, blockId, {
    parts: block.config.parts.filter((part) => part.type !== type),
  });
}

/**
 * Switches the block's machine kind while keeping every part whose type
 * fits the kind (fields preserved). Parts that do not fit stay on the
 * block and are flagged by the inspector; nothing is discarded. The
 * "custom" kind is a no-op that leaves all parts in place.
 */
export function switchBlockKind(
  model: SimulationModel,
  blockId: string,
  kind: BlockType | "custom",
): OperationResult<SimulationModel> {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    return operationFailure(model, `Block "${blockId}" was not found.`);
  }
  if (kind === "custom") {
    return operationSuccess(model);
  }
  const targetPartType = partTypeForBlockKind(kind);
  if (block.config.parts.some((part) => part.type === targetPartType)) {
    return operationSuccess(model);
  }
  return operationSuccess(
    updateBlockConfig(model, blockId, {
      parts: [...block.config.parts, createFactoryPart(targetPartType)],
    }),
  );
}

/**
 * Renames a block id and cascades the reference to wires, schedule
 * calendars, and (via the caller) selection state. Blank and duplicate ids
 * are rejected with a reason instead of silently doing nothing.
 */
export function renameBlock(
  model: SimulationModel,
  blockId: string,
  nextId: string,
): OperationResult<SimulationModel> {
  const block = model.blocks.find((candidate) => candidate.id === blockId);
  if (!block) {
    return operationFailure(model, `Block "${blockId}" was not found.`);
  }
  const trimmed = nextId.trim();
  if (trimmed.length === 0) {
    return operationFailure(model, "Block id cannot be blank.");
  }
  if (trimmed === blockId) {
    return operationSuccess(model);
  }
  if (model.blocks.some((candidate) => candidate.id === trimmed)) {
    return operationFailure(model, `A block with id "${trimmed}" already exists.`);
  }
  return operationSuccess({
    ...model,
    blocks: model.blocks.map((candidate) =>
      candidate.id === blockId ? { ...candidate, id: trimmed } : candidate,
    ),
    wires: model.wires.map((wire) => ({
      ...wire,
      from: wire.from === blockId ? trimmed : wire.from,
      to: wire.to === blockId ? trimmed : wire.to,
    })),
    ...(model.schedule
      ? {
          schedule: {
            ...model.schedule,
            calendars: model.schedule.calendars.map((calendar) =>
              calendar.blockId === blockId
                ? { ...calendar, blockId: trimmed }
                : calendar,
            ),
          },
        }
      : {}),
  });
}

function duplicateTemplateName(
  names: readonly { id: string; name: string }[],
  templateId: string,
  nextName: string,
): boolean {
  return names.some(
    (entry) =>
      entry.id !== templateId &&
      entry.name.trim().toLocaleLowerCase() === nextName.toLocaleLowerCase(),
  );
}

/**
 * Renames a part template. Part templates are copied by value when
 * assigned, so this is label-only for blocks: their assigned copies keep
 * their own fields.
 */
export function renamePartTemplate(
  templates: readonly PartTemplate[],
  templateId: string,
  nextName: string,
): OperationResult<PartTemplate[]> {
  const template = templates.find((entry) => entry.id === templateId);
  if (!template) {
    return operationFailure([...templates], "Part template was not found.");
  }
  const trimmed = nextName.trim();
  if (trimmed.length === 0) {
    return operationFailure([...templates], "Template name cannot be blank.");
  }
  if (duplicateTemplateName(templates, templateId, trimmed)) {
    return operationFailure(
      [...templates],
      `A saved part named "${trimmed}" already exists.`,
    );
  }
  if (trimmed === template.name) {
    return operationSuccess([...templates]);
  }
  return operationSuccess(
    templates.map((entry) =>
      entry.id === templateId ? { ...entry, name: trimmed } : entry,
    ),
  );
}

/** Removes only the palette template; assigned block copies are untouched. */
export function deletePartTemplate(
  templates: readonly PartTemplate[],
  templateId: string,
): PartTemplate[] {
  return templates.filter((entry) => entry.id !== templateId);
}

/**
 * Renames a block template. Palette entries are copied into new blocks at
 * placement time, so this is label-only for already-placed blocks.
 */
export function renameBlockTemplate(
  templates: readonly BlockTemplate[],
  templateId: string,
  nextName: string,
): OperationResult<BlockTemplate[]> {
  const template = templates.find((entry) => entry.id === templateId);
  if (!template) {
    return operationFailure([...templates], "Block template was not found.");
  }
  const trimmed = nextName.trim();
  if (trimmed.length === 0) {
    return operationFailure([...templates], "Template name cannot be blank.");
  }
  if (
    templates.some(
      (entry) =>
        entry.id !== templateId &&
        entry.config.name.trim().toLocaleLowerCase() ===
          trimmed.toLocaleLowerCase(),
    )
  ) {
    return operationFailure(
      [...templates],
      `A saved block type named "${trimmed}" already exists.`,
    );
  }
  if (trimmed === template.config.name) {
    return operationSuccess([...templates]);
  }
  return operationSuccess(
    templates.map((entry) =>
      entry.id === templateId
        ? { ...entry, config: { ...entry.config, name: trimmed } }
        : entry,
    ),
  );
}

/** Removes only the palette template; already-placed blocks are untouched. */
export function deleteBlockTemplate(
  templates: readonly BlockTemplate[],
  templateId: string,
): BlockTemplate[] {
  return templates.filter((entry) => entry.id !== templateId);
}
