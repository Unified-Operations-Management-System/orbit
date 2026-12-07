import { GRID_CELLS_PER_AXIS } from "./grid";
import type { FactoryPart, SimulationModel } from "./simulation-model";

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
