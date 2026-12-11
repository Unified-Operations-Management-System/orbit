import { describe, expect, it } from "vitest";
import {
  MODEL_HISTORY_LIMIT,
  createModelHistory,
  createSimulationModel,
  deleteBlock,
  deleteBlockTemplate,
  deletePartTemplate,
  moveBlock,
  partTypeForBlockKind,
  placeBlock,
  recordModelHistory,
  redoModelHistory,
  removeBlockPart,
  renameBlock,
  renameBlockTemplate,
  renamePartTemplate,
  switchBlockKind,
  tryConnectBlocks,
  tryMoveBlock,
  tryPlaceBlock,
  undoModelHistory,
  updateBlockConfig,
  updateWireDelay,
  updateWireEndpoints,
  upsertBlockPart,
  type BlockTemplate,
  type FactoryPart,
  type PartTemplate,
  type SimulationModel,
  type SimulationSchedule,
} from "../src/simulation-model";
import {
  parseEditorStorage,
  serializeEditorStorage,
} from "../src/editor-storage";

const processorPart: Extract<FactoryPart, { type: "processor" }> = {
  type: "processor",
  inputItem: "raw",
  outputItem: "widget",
  processingTicks: 4,
  scrapPercent: 3,
};

const bufferPart: Extract<FactoryPart, { type: "buffer" }> = {
  type: "buffer",
  item: "widget",
  capacity: 25,
  initialStock: 7,
};

function modelWithBlock(parts: FactoryPart[]): SimulationModel {
  const placed = placeBlock(createSimulationModel(), "block-1", {
    column: 3,
    row: 4,
  });
  return updateBlockConfig(placed, "block-1", { parts });
}

function twoBlockModel(): SimulationModel {
  return placeBlock(
    placeBlock(createSimulationModel(), "block-1", { column: 3, row: 4 }),
    "block-2",
    { column: 5, row: 4 },
  );
}

describe("in-place part editing", () => {
  it("updates an assigned processor part without a template", () => {
    const model = modelWithBlock([processorPart]);
    const result = upsertBlockPart(model, "block-1", {
      ...processorPart,
      scrapPercent: 42,
    });

    expect(result.ok).toBe(true);
    const parts = result.value.blocks[0].config.parts;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: "processor", scrapPercent: 42 });
    // The original model is untouched (immutable update).
    expect(model.blocks[0].config.parts[0]).toMatchObject({
      scrapPercent: 3,
    });
  });

  it("adds a part of a new type and replaces only the same type", () => {
    const withProcessor = modelWithBlock([processorPart]);
    const withBuffer = upsertBlockPart(withProcessor, "block-1", bufferPart);
    expect(withBuffer.ok).toBe(true);
    expect(withBuffer.value.blocks[0].config.parts).toHaveLength(2);

    const replaced = upsertBlockPart(withBuffer.value, "block-1", {
      ...bufferPart,
      capacity: 80,
      initialStock: 80,
    });
    expect(replaced.ok).toBe(true);
    const parts = replaced.value.blocks[0].config.parts;
    expect(parts).toHaveLength(2);
    expect(
      parts.find((part) => part.type === "buffer"),
    ).toMatchObject({ capacity: 80, initialStock: 80 });
  });

  it("rejects invalid values with a visible reason and keeps the last valid part", () => {
    const model = modelWithBlock([processorPart]);
    const result = upsertBlockPart(model, "block-1", {
      ...processorPart,
      scrapPercent: 150,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toMatch(/scrap percentage/i);
    }
    expect(result.value).toBe(model);
    expect(model.blocks[0].config.parts[0]).toMatchObject({
      scrapPercent: 3,
    });
  });

  it("removes only the requested part type", () => {
    const model = modelWithBlock([processorPart, bufferPart]);
    const next = removeBlockPart(model, "block-1", "buffer");
    expect(next.blocks[0].config.parts).toEqual([processorPart]);
    expect(removeBlockPart(next, "block-1", "source")).toBe(next);
  });
});

describe("part and block template crud", () => {
  const partTemplates: PartTemplate[] = [
    { id: "p-1", name: "Fast press", part: processorPart },
    { id: "p-2", name: "Widget store", part: bufferPart },
  ];

  it("renames a part template and rejects blank or duplicate names", () => {
    const renamed = renamePartTemplate(partTemplates, "p-1", "Slower press");
    expect(renamed.ok).toBe(true);
    expect(renamed.value[0].name).toBe("Slower press");

    const blank = renamePartTemplate(partTemplates, "p-1", "   ");
    expect(blank.ok).toBe(false);
    if (!blank.ok) {
      expect(blank.reason).toMatch(/blank/i);
    }

    const duplicate = renamePartTemplate(
      partTemplates,
      "p-1",
      "widget STORE",
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.reason).toMatch(/already exists/i);
    }
  });

  it("deletes only the part template; assigned copies keep their fields", () => {
    // Assignment copies the part value into the block, so deleting the
    // palette template must leave the block's copy intact.
    const assigned = upsertBlockPart(
      modelWithBlock([]),
      "block-1",
      partTemplates[0].part,
    );
    expect(assigned.ok).toBe(true);

    const remaining = deletePartTemplate(partTemplates, "p-1");
    expect(remaining.map((template) => template.id)).toEqual(["p-2"]);
    expect(assigned.value.blocks[0].config.parts).toEqual([processorPart]);
  });

  const blockTemplates: BlockTemplate[] = [
    {
      id: "t-1",
      config: {
        name: "Press line",
        capacityPerMinute: 60,
        enabled: true,
        parts: [processorPart],
      },
    },
    {
      id: "t-2",
      config: {
        name: "Store",
        capacityPerMinute: 60,
        enabled: true,
        parts: [bufferPart],
      },
    },
  ];

  it("renames a block template label and rejects invalid names", () => {
    const renamed = renameBlockTemplate(blockTemplates, "t-1", "Press cell");
    expect(renamed.ok).toBe(true);
    expect(renamed.value[0].config.name).toBe("Press cell");
    expect(renameBlockTemplate(blockTemplates, "t-1", "").ok).toBe(false);
    expect(renameBlockTemplate(blockTemplates, "t-1", "store").ok).toBe(false);
  });

  it("deletes only the block template; placed blocks are untouched", () => {
    const placed = placeBlock(
      createSimulationModel(),
      "placed",
      { column: 1, row: 1 },
      blockTemplates[0].config,
    );
    const remaining = deleteBlockTemplate(blockTemplates, "t-1");
    expect(remaining.map((template) => template.id)).toEqual(["t-2"]);
    expect(placed.blocks[0].config).toEqual(blockTemplates[0].config);
  });

  it("round-trips renamed and deleted templates through editor storage", () => {
    const model = placeBlock(createSimulationModel(), "block-1", {
      column: 1,
      row: 1,
    });
    const renamedParts = renamePartTemplate(
      partTemplates,
      "p-1",
      "Renamed press",
    );
    const renamedBlocks = renameBlockTemplate(
      blockTemplates,
      "t-1",
      "Renamed cell",
    );
    expect(renamedParts.ok && renamedBlocks.ok).toBe(true);
    const serialized = serializeEditorStorage({
      model,
      templates: renamedBlocks.value,
      parts: deletePartTemplate(renamedParts.value, "p-2"),
    });
    const loaded = parseEditorStorage(serialized);
    expect(loaded?.parts.map((template) => template.name)).toEqual([
      "Renamed press",
    ]);
    expect(loaded?.templates.map((template) => template.config.name)).toEqual([
      "Renamed cell",
      "Store",
    ]);
  });
});

describe("machine kind switching", () => {
  it("keeps compatible parts with their fields and retains incompatible parts", () => {
    const model = modelWithBlock([processorPart, bufferPart]);
    const result = switchBlockKind(model, "block-1", "assembler");

    expect(result.ok).toBe(true);
    const parts = result.value.blocks[0].config.parts;
    expect(parts).toHaveLength(2);
    expect(parts.find((part) => part.type === "processor")).toMatchObject({
      scrapPercent: 3,
    });
    // Nothing was discarded, even though the buffer does not fit an assembler.
    expect(parts.find((part) => part.type === "buffer")).toEqual(bufferPart);
  });

  it("adds the kind's default part while keeping every existing part", () => {
    const model = modelWithBlock([bufferPart]);
    const result = switchBlockKind(model, "block-1", "assembler");

    expect(result.ok).toBe(true);
    const parts = result.value.blocks[0].config.parts;
    expect(parts.map((part) => part.type).sort()).toEqual([
      "buffer",
      "processor",
    ]);
    expect(parts.find((part) => part.type === "buffer")).toMatchObject({
      capacity: 25,
      initialStock: 7,
    });
  });

  it("treats the custom kind as a no-op instead of discarding parts", () => {
    const model = modelWithBlock([processorPart, bufferPart]);
    const result = switchBlockKind(model, "block-1", "custom");
    expect(result.ok).toBe(true);
    expect(result.value).toBe(model);
    expect(result.value.blocks[0].config.parts).toHaveLength(2);
  });

  it("maps each machine kind to its part type", () => {
    expect(partTypeForBlockKind("source")).toBe("source");
    expect(partTypeForBlockKind("assembler")).toBe("processor");
    expect(partTypeForBlockKind("buffer")).toBe("buffer");
    expect(partTypeForBlockKind("destination")).toBe("sink");
    expect(switchBlockKind(createSimulationModel(), "missing", "source").ok).toBe(
      false,
    );
  });
});

describe("block id rename", () => {
  const schedule: SimulationSchedule = {
    orders: [],
    calendars: [
      { blockId: "block-1", periodDays: 7, windows: [{ startDay: 0, endDay: 5 }] },
    ],
  };

  function connectedModel(): SimulationModel {
    const connected = tryConnectBlocks(
      { ...twoBlockModel(), schedule },
      "wire-1",
      "block-1",
      "block-2",
    );
    expect(connected.ok).toBe(true);
    return connected.value;
  }

  it("renames the block and cascades wires and calendar references", () => {
    const model = connectedModel();
    const result = renameBlock(model, "block-1", "renamed");

    expect(result.ok).toBe(true);
    const next = result.value;
    expect(next.blocks.map((block) => block.id)).toEqual([
      "renamed",
      "block-2",
    ]);
    expect(next.wires[0]).toEqual({
      id: "wire-1",
      from: "renamed",
      to: "block-2",
      delayTicks: 1,
    });
    expect(next.schedule?.calendars[0].blockId).toBe("renamed");
    // The original model is unchanged.
    expect(model.blocks[0].id).toBe("block-1");
    expect(model.schedule?.calendars[0].blockId).toBe("block-1");
  });

  it("rejects blank and duplicate ids with a reason", () => {
    const model = connectedModel();
    const blank = renameBlock(model, "block-1", "   ");
    expect(blank.ok).toBe(false);
    if (!blank.ok) {
      expect(blank.reason).toMatch(/blank/i);
    }
    expect(blank.value).toBe(model);

    const duplicate = renameBlock(model, "block-1", "block-2");
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.reason).toMatch(/already exists/i);
    }
    expect(duplicate.value).toBe(model);
  });

  it("is undoable because history snapshots the whole model", () => {
    const model = connectedModel();
    let history = createModelHistory();
    const renamed = renameBlock(model, "block-1", "renamed");
    expect(renamed.ok).toBe(true);
    history = recordModelHistory(history, model);

    const undone = undoModelHistory(history, renamed.value);
    expect(undone).not.toBeNull();
    expect(undone?.model).toBe(model);
    expect(undone?.model.wires[0].from).toBe("block-1");
    expect(undone?.model.schedule?.calendars[0].blockId).toBe("block-1");
  });
});

describe("drag-wire and placement model operations", () => {
  it("connects valid distinct blocks and reports self/duplicate rejections", () => {
    const model = twoBlockModel();
    const connected = tryConnectBlocks(model, "wire-1", "block-1", "block-2");
    expect(connected.ok).toBe(true);
    expect(connected.value.wires).toHaveLength(1);

    const self = tryConnectBlocks(model, "wire-2", "block-1", "block-1");
    expect(self.ok).toBe(false);
    if (!self.ok) {
      expect(self.reason).toMatch(/itself/i);
    }

    const duplicate = tryConnectBlocks(
      connected.value,
      "wire-2",
      "block-2",
      "block-1",
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.reason).toMatch(/already exists/i);
    }

    const unknown = tryConnectBlocks(model, "wire-2", "block-1", "missing");
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.reason).toMatch(/not a block/i);
    }
  });

  it("reports occupied cells instead of silently doing nothing", () => {
    const model = twoBlockModel();
    const placed = tryPlaceBlock(model, "block-3", { column: 3, row: 4 });
    expect(placed.ok).toBe(false);
    if (!placed.ok) {
      expect(placed.reason).toMatch(/occupied/i);
    }
    const moved = tryMoveBlock(model, "block-1", { column: 5, row: 4 });
    expect(moved.ok).toBe(false);
    if (!moved.ok) {
      expect(moved.reason).toMatch(/occupied/i);
    }
    // Moving into its own cell is an accepted no-op.
    const same = tryMoveBlock(model, "block-1", { column: 3, row: 4 });
    expect(same.ok).toBe(true);
    expect(same.value).toBe(model);
  });

  it("edits a wire endpoint with self/duplicate validation and undo", () => {
    const base = twoBlockModel();
    const third = placeBlock(base, "block-3", { column: 7, row: 4 });
    const connected = tryConnectBlocks(third, "wire-1", "block-1", "block-2");
    expect(connected.ok).toBe(true);
    const model = connected.value;

    const rewired = updateWireEndpoints(model, "wire-1", { to: "block-3" });
    expect(rewired.ok).toBe(true);
    expect(rewired.value.wires[0]).toMatchObject({
      from: "block-1",
      to: "block-3",
    });

    const self = updateWireEndpoints(model, "wire-1", { to: "block-1" });
    expect(self.ok).toBe(false);
    if (!self.ok) {
      expect(self.reason).toMatch(/same block/i);
    }

    const duplicate = updateWireEndpoints(
      {
        ...model,
        wires: [
          ...model.wires,
          { id: "wire-2", from: "block-2", to: "block-3", delayTicks: 1 },
        ],
      },
      "wire-1",
      { from: "block-2", to: "block-3" },
    );
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.reason).toMatch(/already exists/i);
    }

    const unknown = updateWireEndpoints(model, "wire-1", {
      from: "missing",
    });
    expect(unknown.ok).toBe(false);

    // Whole-state history restores the original endpoint.
    const history = recordModelHistory(createModelHistory(), model);
    const undone = undoModelHistory(history, rewired.value);
    expect(undone?.model.wires[0]).toEqual(model.wires[0]);
  });
});

describe("bounded model history", () => {
  function modelWithName(name: string): SimulationModel {
    return updateBlockConfig(
      placeBlock(createSimulationModel(), "block-1", { column: 1, row: 1 }),
      "block-1",
      { name },
    );
  }

  it("undoes and redoes every edit kind from whole-model snapshots", () => {
    let model = createSimulationModel();
    let history = createModelHistory();
    const commit = (next: SimulationModel) => {
      if (next !== model) {
        history = recordModelHistory(history, model);
        model = next;
      }
    };

    // place
    commit(tryPlaceBlock(model, "block-1", { column: 1, row: 1 }).value);
    // move
    commit(tryMoveBlock(model, "block-1", { column: 2, row: 1 }).value);
    // name + capacity
    commit(updateBlockConfig(model, "block-1", { name: "Press" }));
    commit(updateBlockConfig(model, "block-1", { capacityPerMinute: 75 }));
    // part edit
    const partEdit = upsertBlockPart(model, "block-1", processorPart);
    expect(partEdit.ok).toBe(true);
    commit(partEdit.value);
    // wire delay
    const wired = tryConnectBlocks(model, "wire-1", "block-1", "block-1");
    // self-link is rejected; add a second block for a legal wire.
    commit(tryPlaceBlock(model, "block-2", { column: 4, row: 1 }).value);
    const legal = tryConnectBlocks(model, "wire-1", "block-1", "block-2");
    expect(legal.ok).toBe(true);
    commit(legal.value);
    commit(updateWireDelay(model, "wire-1", 9));
    expect(wired.ok).toBe(false);
    // clear grid
    commit(createSimulationModel());

    expect(model.blocks).toHaveLength(0);
    const afterClear = model;

    const undoClear = undoModelHistory(history, afterClear);
    expect(undoClear?.model.wires[0].delayTicks).toBe(9);
    expect(undoClear?.model.blocks).toHaveLength(2);

    const undoDelay = undoModelHistory(undoClear!.history, undoClear!.model);
    expect(undoDelay?.model.wires[0].delayTicks).toBe(1);

    // Redo re-applies the delay edit.
    const redoDelay = redoModelHistory(undoDelay!.history, undoDelay!.model);
    expect(redoDelay?.model.wires[0].delayTicks).toBe(9);

    // Undo all the way back to the empty model.
    let current = undoDelay!.model;
    let cursor = undoDelay!.history;
    while (cursor.past.length > 0) {
      const step = undoModelHistory(cursor, current);
      if (!step) {
        break;
      }
      current = step.model;
      cursor = step.history;
    }
    expect(current.blocks).toHaveLength(0);
    expect(current.wires).toHaveLength(0);
    expect(cursor.past).toHaveLength(0);
  });

  it("caps retained history and drops the oldest entries", () => {
    let history = createModelHistory();
    for (let index = 0; index < MODEL_HISTORY_LIMIT + 5; index += 1) {
      history = recordModelHistory(
        history,
        updateBlockConfig(
          placeBlock(createSimulationModel(), "block-1", { column: 1, row: 1 }),
          "block-1",
          { name: `Block ${index}` },
        ),
      );
    }
    expect(history.past).toHaveLength(MODEL_HISTORY_LIMIT);
    expect(history.past[0].blocks[0].config.name).toBe("Block 5");
  });

  it("clears the redo branch when a new edit is recorded", () => {
    const first = modelWithName("First");
    const second = modelWithName("Second");
    let history = recordModelHistory(createModelHistory(), first);
    const undone = undoModelHistory(history, second);
    expect(undone?.history.future).toHaveLength(1);
    history = recordModelHistory(undone!.history, first);
    expect(history.future).toHaveLength(0);
  });

  it("preserves the schedule in snapshots so block deletion is undoable", () => {
    const schedule: SimulationSchedule = {
      orders: [],
      calendars: [
        { blockId: "block-1", periodDays: 7, windows: [{ startDay: 0, endDay: 5 }] },
      ],
    };
    const model: SimulationModel = {
      ...placeBlock(createSimulationModel(), "block-1", { column: 1, row: 1 }),
      schedule,
    };
    const deleted = deleteBlock(model, "block-1");
    const history = recordModelHistory(createModelHistory(), model);
    const undone = undoModelHistory(history, deleted);
    expect(undone?.model.schedule?.calendars).toHaveLength(1);
    expect(undone?.model.blocks).toHaveLength(1);
    const redone = redoModelHistory(undone!.history, undone!.model);
    expect(redone?.model).toBe(deleted);
    expect(moveBlock(model, "block-1", { column: 2, row: 1 }).schedule).toEqual(
      schedule,
    );
  });
});
