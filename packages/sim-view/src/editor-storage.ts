import { GRID_CELLS_PER_AXIS } from "./grid";
import {
  formatScheduleErrors,
  getScheduleErrors,
  isFactoryPartValid,
  isScheduleValid,
  type BlockTemplate,
  type FactoryPart,
  type PartTemplate,
  type SimulationBlock,
  type SimulationModel,
  type SimulationSchedule,
} from "./simulation-model";

export interface EditorStorage {
  model: SimulationModel;
  templates: BlockTemplate[];
  parts: PartTemplate[];
}

export function parseEditorStorage(
  serialized: string | null,
): EditorStorage | undefined {
  if (!serialized) {
    return undefined;
  }

  try {
    const value: unknown = JSON.parse(serialized);
    if (
      !isRecord(value) ||
      !isRecord(value.model) ||
      !Array.isArray(value.templates) ||
      (value.parts !== undefined && !Array.isArray(value.parts))
    ) {
      return undefined;
    }

    const blocks: SimulationBlock[] = [];
    if (!Array.isArray(value.model.blocks) || !Array.isArray(value.model.wires)) {
      return undefined;
    }
    const occupied = new Set<string>();
    for (const rawBlock of value.model.blocks) {
      if (!isValidBlock(rawBlock)) {
        return undefined;
      }
      const position = `${rawBlock.column},${rawBlock.row}`;
      if (
        blocks.some((block) => block.id === rawBlock.id) ||
        occupied.has(position)
      ) {
        return undefined;
      }
      occupied.add(position);
      blocks.push(rawBlock);
    }

    const blockIds = new Set(blocks.map((block) => block.id));
    const rawWires = value.model.wires;
    if (!rawWires.every((wire) => isValidWire(wire, blockIds))) {
      return undefined;
    }

    const wires = rawWires.filter((wire) => isValidWire(wire, blockIds));
    const wireIds = new Set<string>();
    const wirePairs = new Set<string>();
    for (const wire of wires) {
      const pair = [wire.from, wire.to].sort().join("\n");
      if (wireIds.has(wire.id) || wirePairs.has(pair)) {
        return undefined;
      }
      wireIds.add(wire.id);
      wirePairs.add(pair);
    }
    const templates: BlockTemplate[] = [];
    const templateIds = new Set<string>();
    for (const template of value.templates) {
      if (
        !isRecord(template) ||
        typeof template.id !== "string" ||
        !template.id ||
        !isValidConfig(template.config)
      ) {
        return undefined;
      }
      if (templateIds.has(template.id)) {
        return undefined;
      }
      templateIds.add(template.id);
      templates.push({
        id: template.id,
        config: {
          ...template.config,
          parts: [...template.config.parts],
        },
      });
    }

    const parts: PartTemplate[] = [];
    const partIds = new Set<string>();
    for (const template of value.parts ?? []) {
      if (
        !isRecord(template) ||
        typeof template.id !== "string" ||
        !template.id ||
        typeof template.name !== "string" ||
        !template.name.trim() ||
        !isFactoryPartValid(template.part)
      ) {
        return undefined;
      }
      if (partIds.has(template.id)) {
        return undefined;
      }
      partIds.add(template.id);
      parts.push({
        id: template.id,
        name: template.name,
        part: template.part,
      });
    }

    let schedule: SimulationSchedule | undefined;
    if (value.model.schedule !== undefined) {
      if (!isScheduleValid(value.model.schedule, blockIds)) {
        return undefined;
      }
      schedule = normalizeSchedule(value.model.schedule);
    }

    return {
      model: schedule ? { blocks, wires, schedule } : { blocks, wires },
      templates,
      parts,
    };
  } catch {
    return undefined;
  }
}

export function serializeEditorStorage(storage: EditorStorage): string {
  return JSON.stringify(storage);
}

export function parseSchematicModel(value: unknown): SimulationModel | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const rawBlocks = value.blocks;
  const rawConnections = value.connections;
  if (!Array.isArray(rawBlocks) || !Array.isArray(rawConnections)) {
    return undefined;
  }

  const blocks: SimulationBlock[] = [];
  const occupied = new Set<string>();
  for (const rawBlock of rawBlocks) {
    if (
      !isRecord(rawBlock) ||
      typeof rawBlock.id !== "string" ||
      rawBlock.id.length === 0 ||
      typeof rawBlock.name !== "string"
    ) {
      return undefined;
    }
    const position = rawBlock.position;
    if (
      !isRecord(position) ||
      typeof position.column !== "number" ||
      typeof position.row !== "number"
    ) {
      return undefined;
    }
    const config = rawBlock.config;
    const candidate = {
      name: rawBlock.name,
      enabled: isRecord(config) ? config.enabled : undefined,
      capacityPerMinute: isRecord(config) ? config.capacityPerMinute : undefined,
      parts: isRecord(config) ? config.parts : undefined,
    };
    if (!isValidConfig(candidate)) {
      return undefined;
    }
    if (
      !Number.isInteger(position.column) ||
      !Number.isInteger(position.row) ||
      position.column < 0 ||
      position.column >= GRID_CELLS_PER_AXIS ||
      position.row < 0 ||
      position.row >= GRID_CELLS_PER_AXIS
    ) {
      return undefined;
    }
    const key = `${position.column},${position.row}`;
    if (blocks.some((block) => block.id === rawBlock.id) || occupied.has(key)) {
      return undefined;
    }
    occupied.add(key);
    blocks.push({
      id: rawBlock.id,
      column: position.column,
      row: position.row,
      config: {
        name: candidate.name,
        capacityPerMinute: candidate.capacityPerMinute,
        enabled: candidate.enabled,
        parts: [...candidate.parts],
      },
    });
  }

  const blockIds = new Set(blocks.map((block) => block.id));
  const wires: SimulationModel["wires"] = [];
  for (const rawWire of rawConnections) {
    if (!isRecord(rawWire)) {
      return undefined;
    }
    const candidate = {
      id: rawWire.id,
      from: rawWire.from,
      to: rawWire.to,
      delayTicks:
        typeof rawWire.delayTicks === "number" ? rawWire.delayTicks : 1,
    };
    if (!isValidWire(candidate, blockIds)) {
      return undefined;
    }
    wires.push({
      id: candidate.id,
      from: candidate.from,
      to: candidate.to,
      delayTicks: candidate.delayTicks,
    });
  }

  const wireIds = new Set<string>();
  const wirePairs = new Set<string>();
  for (const wire of wires) {
    const pair = [wire.from, wire.to].sort().join("\n");
    if (wireIds.has(wire.id) || wirePairs.has(pair)) {
      return undefined;
    }
    wireIds.add(wire.id);
    wirePairs.add(pair);
  }

  return { blocks, wires };
}

export type DesignEnvelopeParseResult =
  | { ok: true; model: SimulationModel }
  | { ok: false; reason: string };

/**
 * Parses the run-request-shaped design file written by Export JSON:
 * `{schematic}` or `{schematic, scenario}`. Returns `undefined` when the
 * value is not an envelope (callers fall back to editor storage and bare
 * schematic parsing). A present-but-invalid scenario rejects the whole file
 * with a field-specific reason so import never applies a partial design.
 */
export function parseDesignEnvelope(
  value: unknown,
): DesignEnvelopeParseResult | undefined {
  if (
    !isRecord(value) ||
    !isRecord(value.schematic) ||
    (value.scenario !== undefined && !isRecord(value.scenario))
  ) {
    return undefined;
  }
  if (!hasOnlyKeys(value, ["schematic", "scenario"])) {
    return {
      ok: false,
      reason:
        "Design files may only contain the schematic and its optional scenario.",
    };
  }
  const model = parseSchematicModel(value.schematic);
  if (!model) {
    return { ok: false, reason: "The schematic in this file is invalid." };
  }
  if (value.scenario === undefined) {
    return { ok: true, model };
  }
  const blockIds = new Set(model.blocks.map((block) => block.id));
  const errors = getScheduleErrors(value.scenario, blockIds);
  if (errors.length > 0) {
    return {
      ok: false,
      reason: formatScheduleErrors(errors),
    };
  }
  return {
    ok: true,
    model: {
      ...model,
      schedule: normalizeSchedule(
        value.scenario as unknown as SimulationSchedule,
      ),
    },
  };
}

function isValidBlock(value: unknown): value is SimulationBlock {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.column === "number" &&
    Number.isInteger(value.column) &&
    value.column >= 0 &&
    value.column < GRID_CELLS_PER_AXIS &&
    typeof value.row === "number" &&
    Number.isInteger(value.row) &&
    value.row >= 0 &&
    value.row < GRID_CELLS_PER_AXIS &&
    isValidConfig(value.config)
  );
}

function isValidConfig(value: unknown): value is SimulationBlock["config"] {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    value.name.trim().length > 0 &&
    typeof value.enabled === "boolean" &&
    typeof value.capacityPerMinute === "number" &&
    Number.isFinite(value.capacityPerMinute) &&
    value.capacityPerMinute >= 0 &&
    isValidParts(value.parts)
  );
}

function isValidParts(value: unknown): value is FactoryPart[] {
  if (!Array.isArray(value)) {
    return false;
  }
  const parts = value.filter(isFactoryPartValid);
  return parts.length === value.length;
}

function isValidWire(
  value: unknown,
  blockIds: ReadonlySet<string>,
): value is SimulationModel["wires"][number] {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.from === "string" &&
    typeof value.to === "string" &&
    value.from !== value.to &&
    blockIds.has(value.from) &&
    blockIds.has(value.to) &&
    typeof value.delayTicks === "number" &&
    Number.isSafeInteger(value.delayTicks) &&
    value.delayTicks >= 1
  );
}

function normalizeSchedule(schedule: SimulationSchedule): SimulationSchedule {
  return {
    ...(schedule.horizonDays !== undefined
      ? { horizonDays: schedule.horizonDays }
      : {}),
    ...(schedule.warmupDays !== undefined
      ? { warmupDays: schedule.warmupDays }
      : {}),
    ...(schedule.seed !== undefined ? { seed: schedule.seed } : {}),
    orders: (Array.isArray(schedule.orders) ? schedule.orders : []).map(
      (order) => ({
        id: order.id,
        item: order.item,
        quantity: order.quantity,
        releaseDay: order.releaseDay,
        ...(order.dueDay !== undefined ? { dueDay: order.dueDay } : {}),
        ...(order.priority !== undefined ? { priority: order.priority } : {}),
      }),
    ),
    calendars: (
      Array.isArray(schedule.calendars) ? schedule.calendars : []
    ).map((calendar) => ({
      blockId: calendar.blockId,
      periodDays: calendar.periodDays,
      windows: (Array.isArray(calendar.windows) ? calendar.windows : []).map(
        (window) => ({ startDay: window.startDay, endDay: window.endDay }),
      ),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(
  record: Record<string, unknown>,
  keys: readonly string[],
): boolean {
  return Object.keys(record).every((key) => keys.includes(key));
}
