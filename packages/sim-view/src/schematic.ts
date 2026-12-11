import { GRID_CELLS_PER_AXIS } from "./grid";
import type {
  FactoryPart,
  ScheduleCalendar,
  ScheduleOrder,
  SimulationModel,
  SimulationSchedule,
} from "./simulation-model";

export interface Schematic {
  schemaVersion: "1.0";
  grid: {
    columns: number;
    rows: number;
    coordinateSystem: "zero-based";
  };
  blocks: Array<{
    id: string;
    name: string;
    position: {
      column: number;
      row: number;
    };
    config: {
      capacityPerMinute: number;
      enabled: boolean;
      parts: FactoryPart[];
    };
  }>;
  connections: Array<{
    id: string;
    from: string;
    to: string;
    delayTicks: number;
  }>;
}

export function createSchematic(model: SimulationModel): Schematic {
  return {
    schemaVersion: "1.0",
    grid: {
      columns: GRID_CELLS_PER_AXIS,
      rows: GRID_CELLS_PER_AXIS,
      coordinateSystem: "zero-based",
    },
    blocks: model.blocks.map((block) => ({
      id: block.id,
      name: block.config.name,
      position: {
        column: block.column,
        row: block.row,
      },
      config: {
        capacityPerMinute: block.config.capacityPerMinute,
        enabled: block.config.enabled,
        parts: block.config.parts,
      },
    })),
    connections: model.wires.map((wire) => ({
      id: wire.id,
      from: wire.from,
      to: wire.to,
      delayTicks: wire.delayTicks,
    })),
  };
}

export interface SimulationRunRequest {
  schematic: Schematic;
  scenario?: SimulationSchedule;
}

function cleanOrder(order: ScheduleOrder): ScheduleOrder {
  return {
    id: order.id,
    item: order.item,
    quantity: order.quantity,
    releaseDay: order.releaseDay,
    ...(order.dueDay !== undefined ? { dueDay: order.dueDay } : {}),
    ...(order.priority !== undefined ? { priority: order.priority } : {}),
  };
}

function cleanCalendar(calendar: ScheduleCalendar): ScheduleCalendar {
  return {
    blockId: calendar.blockId,
    periodDays: calendar.periodDays,
    windows: (calendar.windows ?? []).map((window) => ({
      startDay: window.startDay,
      endDay: window.endDay,
    })),
  };
}

/**
 * Builds the POST /runs body: `{schematic}` alone when the model has no
 * schedule, otherwise `{schematic, scenario}` with only the defined
 * schedule fields and JSON-clean orders/calendars. The scenario is a
 * run-request-only envelope field; it never enters the schematic.
 */
export function createRunRequest(
  model: SimulationModel,
): SimulationRunRequest {
  const schematic = createSchematic(model);
  if (model.schedule === undefined) {
    return { schematic };
  }
  const schedule = model.schedule;
  const scenario: SimulationSchedule = {
    ...(schedule.horizonDays !== undefined
      ? { horizonDays: schedule.horizonDays }
      : {}),
    ...(schedule.warmupDays !== undefined
      ? { warmupDays: schedule.warmupDays }
      : {}),
    ...(schedule.seed !== undefined ? { seed: schedule.seed } : {}),
    orders: (schedule.orders ?? []).map(cleanOrder),
    calendars: (schedule.calendars ?? []).map(cleanCalendar),
  };
  return { schematic, scenario };
}
