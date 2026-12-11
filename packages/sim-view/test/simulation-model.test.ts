import { describe, expect, it } from "vitest";
import { createGrid, pointToPosition, positionToPoint } from "../src/grid";
import {
  connectBlocks,
  createBlockConfigForType,
  createDemoSimulationModel,
  createSimulationModel,
  deleteBlock,
  deleteWire,
  isScheduleValid,
  moveBlock,
  placeBlock,
  restoreBlock,
  reverseWire,
  updateBlockConfig,
  updateWireDelay,
  getBlockType,
  type FactoryPart,
  type SimulationSchedule,
} from "../src/simulation-model";
import { createSchematic } from "../src/schematic";
import {
  parseEditorStorage,
  serializeEditorStorage,
} from "../src/editor-storage";

describe("grid positions", () => {
  it("converts between cells and their centered grid points", () => {
    const grid = createGrid();
    const position = { column: 52, row: 42 };

    expect(pointToPosition(positionToPoint(position, grid), grid)).toEqual(
      position,
    );
  });

  it("rejects points outside the grid", () => {
    expect(pointToPosition({ x: -2049, y: 0 }, createGrid())).toBeUndefined();
  });
});

describe("simulation model", () => {
  it("creates a connected sample production line", () => {
    const model = createDemoSimulationModel();

    expect(model.blocks.map((block) => block.config.name)).toEqual([
      "Metal Source",
      "Assembler",
      "Product Destination",
    ]);
    expect(model.wires).toEqual([
      { id: "source-to-assembler", from: "source", to: "assembler", delayTicks: 2 },
      { id: "assembler-to-destination", from: "assembler", to: "destination", delayTicks: 3 },
    ]);
    expect(model.blocks.every((block) => block.config.enabled)).toBe(true);
    expect(
      model.blocks.map((block) =>
        block.config.parts.map(({ type }) => type),
      ),
    ).toEqual([["source"], ["processor"], ["sink"]]);
    expect(
      model.blocks.map((block) => block.config.parts[0]),
    ).toEqual([
      {
        type: "source",
        item: "metal-blank",
        quantityPerCycle: 2,
        intervalTicks: 8,
      },
      {
        type: "processor",
        inputItem: "metal-blank",
        outputItem: "finished-widget",
        processingTicks: 8,
        scrapPercent: 0,
      },
      { type: "sink", item: "finished-widget", quantityPerCycle: 1 },
    ]);
    expect(createSchematic(model).blocks[0].config.parts).toEqual(
      model.blocks[0].config.parts,
    );
    expect(createSchematic(model).connections[0].delayTicks).toBe(2);
  });

  it("accepts multiple valid parts and rejects duplicates or invalid settings", () => {
    const model = placeBlock(createSimulationModel(), "block-1", {
      column: 4,
      row: 7,
    });
    const sourcePart: Extract<FactoryPart, { type: "source" }> = {
      type: "source",
      item: "metal-blank",
      quantityPerCycle: 2,
      intervalTicks: 8,
    };
    const parts: FactoryPart[] = [
      sourcePart,
      {
        type: "processor" as const,
        inputItem: "metal-blank",
        outputItem: "widget",
        processingTicks: 5,
        scrapPercent: 3,
      },
    ];

    expect(updateBlockConfig(model, "block-1", { parts }).blocks[0].config.parts)
      .toEqual(parts);
    expect(
      updateBlockConfig(model, "block-1", {
        parts: [...parts, sourcePart],
      }),
    ).toBe(model);
    expect(
      updateBlockConfig(model, "block-1", {
        parts: [{ ...sourcePart, intervalTicks: 0 }],
      }),
    ).toBe(model);
  });

  it("places blocks in empty cells only", () => {
    const empty = createSimulationModel();
    const placed = placeBlock(empty, "block-1", { column: 4, row: 7 });

    expect(placed.blocks).toEqual([
      {
        id: "block-1",
        column: 4,
        row: 7,
        config: {
          name: "Block 1",
          capacityPerMinute: 60,
          enabled: true,
          parts: [],
        },
      },
    ]);
    expect(placeBlock(placed, "block-2", { column: 4, row: 7 })).toBe(placed);
    expect(placeBlock(placed, "block-1", { column: 5, row: 7 })).toBe(placed);
    expect(placeBlock(placed, "block-3", { column: -1, row: 7 })).toBe(placed);
    expect(placeBlock(placed, "block-4", { column: 128, row: 7 })).toBe(placed);
  });

  it("updates block configuration without mutating the model", () => {
    const model = placeBlock(createSimulationModel(), "block-1", {
      column: 4,
      row: 7,
    });
    const updated = updateBlockConfig(model, "block-1", {
      name: "Assembler",
      capacityPerMinute: 95,
      enabled: false,
      parts: [],
    });
    expect(updated.blocks[0].config).toEqual({
      name: "Assembler",
      capacityPerMinute: 95,
      enabled: false,
      parts: [],
    });
    expect(model.blocks[0].config.name).toBe("Block 1");
    expect(
      updateBlockConfig(updated, "block-1", { capacityPerMinute: -1 }),
    ).toBe(updated);
    expect(updateBlockConfig(updated, "missing", { enabled: false })).toBe(
      updated,
    );
  });

  it("moves a block to an unoccupied cell without breaking its connections", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", {
        column: 4,
        row: 7,
      }),
      "block-2",
      { column: 5, row: 7 },
    );
    const connected = connectBlocks(withBlocks, "wire-1", "block-1", "block-2");
    const moved = moveBlock(connected, "block-1", { column: 8, row: 9 });

    expect(moved.blocks[0]).toMatchObject({
      id: "block-1",
      column: 8,
      row: 9,
    });
    expect(moved.wires).toEqual(connected.wires);
    expect(moveBlock(moved, "block-1", { column: 5, row: 7 })).toBe(moved);
    expect(moveBlock(moved, "block-1", { column: 128, row: 7 })).toBe(moved);
    expect(moveBlock(moved, "missing", { column: 2, row: 2 })).toBe(moved);
  });

  it("deletes a block and its connected wires", () => {
    const withBlocks = placeBlock(
      placeBlock(
        placeBlock(createSimulationModel(), "block-1", {
          column: 4,
          row: 7,
        }),
        "block-2",
        { column: 5, row: 7 },
      ),
      "block-3",
      { column: 6, row: 7 },
    );
    const connected = connectBlocks(
      connectBlocks(withBlocks, "wire-1", "block-1", "block-2"),
      "wire-2",
      "block-2",
      "block-3",
    );
    const deleted = deleteBlock(connected, "block-2");

    expect(deleted.blocks.map((block) => block.id)).toEqual([
      "block-1",
      "block-3",
    ]);
    expect(deleted.wires).toEqual([]);
    expect(deleteBlock(deleted, "missing")).toBe(deleted);
  });

  it("restores a deleted block and its connections", () => {
    const withBlocks = placeBlock(
      placeBlock(
        placeBlock(createSimulationModel(), "block-1", {
          column: 4,
          row: 7,
        }),
        "block-2",
        { column: 5, row: 7 },
      ),
      "block-3",
      { column: 6, row: 7 },
    );
    const connected = connectBlocks(
      connectBlocks(withBlocks, "wire-1", "block-1", "block-2"),
      "wire-2",
      "block-2",
      "block-3",
    );
    const deleted = deleteBlock(connected, "block-2");
    const block = connected.blocks[1];
    const connectedWires = connected.wires.filter(
      (wire) => wire.from === block.id || wire.to === block.id,
    );
    const restored = restoreBlock(deleted, block, connectedWires, 1);

    expect(restored).toEqual(connected);
    expect(restoreBlock(restored, block, connectedWires, 1)).toBe(restored);
    expect(
      restoreBlock(
        deleted,
        block,
        [{ id: "wire-3", from: "block-1", to: "missing", delayTicks: 1 }],
      ),
    ).toBe(deleted);
  });

  it("connects distinct blocks once, regardless of direction", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", {
        column: 4,
        row: 7,
      }),
      "block-2",
      { column: 5, row: 7 },
    );
    const connected = connectBlocks(withBlocks, "wire-1", "block-1", "block-2");

    expect(connected.wires).toEqual([
      { id: "wire-1", from: "block-1", to: "block-2", delayTicks: 1 },
    ]);
    expect(
      connectBlocks(connected, "wire-2", "block-2", "block-1"),
    ).toBe(connected);
    expect(connectBlocks(withBlocks, "wire-1", "block-1", "block-1")).toBe(
      withBlocks,
    );
    expect(connectBlocks(withBlocks, "wire-1", "block-1", "missing")).toBe(
      withBlocks,
    );
  });

  it("updates transport delay and rejects invalid delays", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", { column: 4, row: 7 }),
      "block-2",
      { column: 5, row: 7 },
    );
    const connected = connectBlocks(withBlocks, "wire-1", "block-1", "block-2");
    const delayed = updateWireDelay(connected, "wire-1", 6);

    expect(delayed.wires[0].delayTicks).toBe(6);
    expect(updateWireDelay(delayed, "wire-1", 0)).toBe(delayed);
    expect(updateWireDelay(delayed, "missing", 3)).toBe(delayed);
  });

  it("assigns source and assembler roles to configured blocks", () => {
    const sourceConfig = createBlockConfigForType("Ore source", "source");
    expect(sourceConfig.parts[0].type).toBe("source");
    expect(getBlockType(sourceConfig)).toBe("source");
    expect(
      createBlockConfigForType("Assembler", "assembler").parts[0].type,
    ).toBe("processor");
    expect(
      getBlockType(createDemoSimulationModel().blocks[1].config),
    ).toBe("assembler");
    expect(
      getBlockType(createDemoSimulationModel().blocks[2].config),
    ).toBe("destination");
  });

  it("persists and validates the editable design and reusable configurations", () => {
    const model = createDemoSimulationModel();
    const savedPart = {
      id: "part-ore",
      name: "Ore feed",
      part: {
        type: "source" as const,
        item: "ore",
        quantityPerCycle: 2,
        intervalTicks: 5,
      },
    };
    const serialized = serializeEditorStorage({
      model,
      templates: [{ id: "press", config: model.blocks[1].config }],
      parts: [savedPart],
    });
    const loaded = parseEditorStorage(serialized);

    expect(loaded?.model).toEqual(model);
    expect(loaded?.templates[0].config).toEqual(model.blocks[1].config);
    expect(loaded?.parts).toEqual([savedPart]);
    expect(parseEditorStorage("{")).toBeUndefined();
    expect(parseEditorStorage(null)).toBeUndefined();
    expect(
      parseEditorStorage(
        JSON.stringify({
          model,
          templates: [{ id: "press", config: model.blocks[1].config }],
        }),
      )?.parts,
    ).toEqual([]);
    expect(
      parseEditorStorage(
        JSON.stringify({
          model,
          templates: [],
          parts: [{ id: "bad", name: "Bad part", part: { type: "processor" } }],
        }),
      ),
    ).toBeUndefined();
    expect(
      parseEditorStorage(
        JSON.stringify({
          model: { blocks: [], wires: [{ id: "wire", from: "missing", to: "also-missing", delayTicks: 1 }] },
          templates: [],
        }),
      ),
    ).toBeUndefined();
  });

  it("reverses a connection direction without mutating the model", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", {
        column: 4,
        row: 7,
      }),
      "block-2",
      { column: 5, row: 7 },
    );
    const connected = connectBlocks(withBlocks, "wire-1", "block-1", "block-2");
    const reversed = reverseWire(connected, "wire-1");

    expect(reversed.wires).toEqual([
      { id: "wire-1", from: "block-2", to: "block-1", delayTicks: 1 },
    ]);
    expect(connected.wires).toEqual([
      { id: "wire-1", from: "block-1", to: "block-2", delayTicks: 1 },
    ]);
    expect(reverseWire(reversed, "missing")).toBe(reversed);
  });

  it("serializes the current grid as a versioned backend schematic", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", {
        column: 4,
        row: 7,
      }),
      "block-2",
      { column: 5, row: 7 },
    );
    const configured = updateBlockConfig(withBlocks, "block-1", {
      name: "Assembler",
      capacityPerMinute: 90,
      enabled: false,
      parts: [],
    });
    const model = connectBlocks(configured, "wire-1", "block-2", "block-1");

    expect(createSchematic(model)).toEqual({
      schemaVersion: "1.0",
      grid: {
        columns: 128,
        rows: 128,
        coordinateSystem: "zero-based",
      },
      blocks: [
        {
          id: "block-1",
          name: "Assembler",
          position: { column: 4, row: 7 },
          config: { capacityPerMinute: 90, enabled: false, parts: [] },
        },
        {
          id: "block-2",
          name: "Block 2",
          position: { column: 5, row: 7 },
          config: { capacityPerMinute: 60, enabled: true, parts: [] },
        },
      ],
      connections: [
        { id: "wire-1", from: "block-2", to: "block-1", delayTicks: 1 },
      ],
    });
  });

  it("deletes a connection without changing blocks or the original model", () => {
    const withBlocks = placeBlock(
      placeBlock(createSimulationModel(), "block-1", {
        column: 4,
        row: 7,
      }),
      "block-2",
      { column: 5, row: 7 },
    );
    const connected = connectBlocks(withBlocks, "wire-1", "block-1", "block-2");
    const deleted = deleteWire(connected, "wire-1");

    expect(deleted).toEqual({ ...connected, wires: [] });
    expect(connected.wires).toHaveLength(1);
    expect(deleteWire(deleted, "missing")).toBe(deleted);
  });
});

describe("simulation schedule validation", () => {
  const validSchedule: SimulationSchedule = {
    horizonDays: 5,
    warmupDays: 1,
    seed: 7,
    orders: [
      {
        id: "o-1",
        item: "plate",
        quantity: 2,
        releaseDay: 0,
        dueDay: 4,
        priority: 3,
      },
      { id: "o-2", item: "widget", quantity: 1, releaseDay: 2 },
    ],
    calendars: [
      {
        blockId: "source",
        periodDays: 7,
        windows: [{ startDay: 0, endDay: 5 }],
      },
    ],
  };

  it("accepts a complete valid schedule with or without known block ids", () => {
    expect(isScheduleValid(validSchedule)).toBe(true);
    expect(isScheduleValid(validSchedule, ["source"])).toBe(true);
    expect(isScheduleValid(validSchedule, new Set(["source"]))).toBe(true);
    // Any subset of top-level fields is allowed (Go defaults apply).
    expect(isScheduleValid({ orders: [], calendars: [] })).toBe(true);
    expect(isScheduleValid({})).toBe(true);
    expect(isScheduleValid({ seed: 0, orders: [], calendars: [] })).toBe(true);
  });

  it("rejects non-object schedules", () => {
    expect(isScheduleValid(undefined)).toBe(false);
    expect(isScheduleValid(null)).toBe(false);
    expect(isScheduleValid([])).toBe(false);
    expect(isScheduleValid("schedule")).toBe(false);
    expect(isScheduleValid({ ...validSchedule, bogus: 1 })).toBe(false);
  });

  it("enforces horizon, warmup, and seed bounds including safe integers", () => {
    const base = { orders: [], calendars: [] };
    expect(isScheduleValid({ ...base, horizonDays: 0 })).toBe(false);
    expect(isScheduleValid({ ...base, horizonDays: -1 })).toBe(false);
    expect(isScheduleValid({ ...base, horizonDays: 1.5 })).toBe(false);
    expect(isScheduleValid({ ...base, horizonDays: 1 })).toBe(true);
    expect(
      isScheduleValid({ ...base, horizonDays: 5, warmupDays: 5 }),
    ).toBe(false);
    expect(
      isScheduleValid({ ...base, horizonDays: 5, warmupDays: -1 }),
    ).toBe(false);
    expect(
      isScheduleValid({ ...base, horizonDays: 5, warmupDays: 4 }),
    ).toBe(true);
    // Warmup is checked against the default horizon (365) when omitted.
    expect(isScheduleValid({ ...base, warmupDays: 365 })).toBe(false);
    expect(isScheduleValid({ ...base, warmupDays: 364 })).toBe(true);
    expect(isScheduleValid({ ...base, seed: -1 })).toBe(false);
    expect(isScheduleValid({ ...base, seed: 1.5 })).toBe(false);
    expect(isScheduleValid({ ...base, seed: 9007199254740991 })).toBe(true);
    expect(isScheduleValid({ ...base, seed: 9007199254740992 })).toBe(false);
  });

  it("enforces order bounds and uniqueness", () => {
    const order = {
      id: "o-1",
      item: "plate",
      quantity: 1,
      releaseDay: 0,
    };
    const wrap = (orders: unknown[]) => ({ horizonDays: 5, orders, calendars: [] });
    expect(isScheduleValid(wrap([order]))).toBe(true);
    expect(isScheduleValid(wrap([{ ...order, quantity: 0 }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, quantity: -1 }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, quantity: 1.5 }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, id: "" }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, id: "   " }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, item: "" }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, releaseDay: 5 }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, releaseDay: -1 }]))).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...order, releaseDay: 2, dueDay: 1 }])),
    ).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...order, releaseDay: 2, dueDay: 2 }])),
    ).toBe(true);
    // Go imposes no horizon upper bound on dueDay.
    expect(
      isScheduleValid(wrap([{ ...order, releaseDay: 2, dueDay: 10 }])),
    ).toBe(true);
    expect(isScheduleValid(wrap([{ ...order, priority: -3 }]))).toBe(true);
    expect(isScheduleValid(wrap([{ ...order, priority: 1.5 }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, priority: 9007199254740992 }]))).toBe(
      false,
    );
    expect(isScheduleValid(wrap([order, order]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...order, bogus: 1 }]))).toBe(false);
    expect(
      isScheduleValid(wrap([{ id: "o-1", item: "plate", quantity: 1 }])),
    ).toBe(false);
  });

  it("enforces calendar bounds, duplicates, and known block ids", () => {
    const calendar = {
      blockId: "source",
      periodDays: 7,
      windows: [{ startDay: 0, endDay: 5 }],
    };
    const wrap = (calendars: unknown[]) => ({ horizonDays: 5, orders: [], calendars });
    expect(isScheduleValid(wrap([calendar]))).toBe(true);
    expect(isScheduleValid(wrap([{ ...calendar, blockId: "" }]))).toBe(false);
    expect(isScheduleValid(wrap([{ ...calendar, periodDays: 0 }]))).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...calendar, windows: [{ startDay: 3, endDay: 3 }] }])),
    ).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...calendar, windows: [{ startDay: 0, endDay: 8 }] }])),
    ).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...calendar, windows: [{ startDay: -1, endDay: 5 }] }])),
    ).toBe(false);
    expect(
      isScheduleValid(wrap([{ ...calendar, windows: [{ startDay: 0.5, endDay: 5 }] }])),
    ).toBe(false);
    expect(isScheduleValid(wrap([calendar, calendar]))).toBe(false);
    expect(isScheduleValid(wrap([calendar]), ["other"])).toBe(false);
    expect(isScheduleValid(wrap([calendar]), ["source"])).toBe(true);
    expect(
      isScheduleValid(wrap([{ ...calendar, windows: [{ startDay: 0, endDay: 5, bogus: 1 }] }])),
    ).toBe(false);
    expect(isScheduleValid(wrap([{ blockId: "source", periodDays: 7 }]))).toBe(
      false,
    );
    // An empty windows array is valid at the contract level.
    expect(isScheduleValid(wrap([{ ...calendar, windows: [] }]))).toBe(true);
  });

  it("preserves the schedule across model mutations", () => {
    const model = {
      ...createDemoSimulationModel(),
      schedule: validSchedule,
    };
    expect(deleteBlock(model, "assembler").schedule).toEqual(validSchedule);
    expect(placeBlock(model, "extra", { column: 0, row: 0 }).schedule).toEqual(
      validSchedule,
    );
    expect(
      moveBlock(model, "source", { column: 0, row: 0 }).schedule,
    ).toEqual(validSchedule);
    const deleted = deleteBlock(model, "assembler");
    expect(
      restoreBlock(
        deleted,
        model.blocks[1],
        model.wires.filter(
          (wire) => wire.from === "assembler" || wire.to === "assembler",
        ),
        1,
      ).schedule,
    ).toEqual(validSchedule);
  });
});
