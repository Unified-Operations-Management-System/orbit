import { describe, expect, it } from "vitest";
import {
  addScheduleOrder,
  clearGrid,
  collectPartItems,
  createDemoSimulationModel,
  createEmptySchedule,
  createModelHistory,
  createScheduleOrder,
  createSimulationModel,
  deleteBlock,
  formatScheduleErrors,
  getScheduleErrors,
  isScheduleValid,
  parseScheduleNumberField,
  recordModelHistory,
  removeScheduleOrder,
  replaceSchedule,
  setScheduleCalendar,
  undoModelHistory,
  updateScheduleField,
  updateScheduleOrder,
  type ScheduleCalendar,
  type ScheduleOrder,
  type SimulationModel,
  type SimulationSchedule,
} from "../src/simulation-model";
import {
  parseDesignEnvelope,
  parseSchematicModel,
} from "../src/editor-storage";
import { createRunRequest, createSchematic } from "../src/schematic";

const calendar: ScheduleCalendar = {
  blockId: "source",
  periodDays: 7,
  windows: [{ startDay: 0, endDay: 5 }],
};

const order: ScheduleOrder = {
  id: "order-1",
  item: "metal-blank",
  quantity: 2,
  releaseDay: 0,
  dueDay: 4,
};

function scheduledDemo(): SimulationModel {
  return replaceSchedule(createDemoSimulationModel(), {
    horizonDays: 30,
    warmupDays: 2,
    seed: 7,
    orders: [order],
    calendars: [calendar],
  });
}

describe("block deletion cascades schedule calendars (AE2)", () => {
  it("removes the deleted block's calendar and leaves the schedule valid", () => {
    const model = scheduledDemo();
    const deleted = deleteBlock(model, "source");

    expect(deleted.blocks.some((block) => block.id === "source")).toBe(false);
    expect(
      deleted.schedule?.calendars.some(
        (entry) => entry.blockId === "source",
      ),
    ).toBe(false);
    expect(deleted.schedule?.calendars).toEqual([]);
    expect(
      isScheduleValid(
        deleted.schedule,
        deleted.blocks.map((block) => block.id),
      ),
    ).toBe(true);
  });

  it("keeps calendars for the blocks that remain", () => {
    const secondCalendar: ScheduleCalendar = {
      blockId: "assembler",
      periodDays: 7,
      windows: [{ startDay: 0, endDay: 3 }],
    };
    const model = replaceSchedule(createDemoSimulationModel(), {
      ...createEmptySchedule(),
      calendars: [calendar, secondCalendar],
    });

    const deleted = deleteBlock(model, "source");
    expect(deleted.schedule?.calendars).toEqual([secondCalendar]);
  });

  it("undo restores the deleted block and its calendar together", () => {
    const model = scheduledDemo();
    const deleted = deleteBlock(model, "source");
    const history = recordModelHistory(createModelHistory(), model);

    const undone = undoModelHistory(history, deleted);
    expect(undone).not.toBeNull();
    expect(
      undone?.model.blocks.some((block) => block.id === "source"),
    ).toBe(true);
    expect(undone?.model.schedule?.calendars).toEqual([calendar]);
    expect(undone?.model).toEqual(model);
  });
});

describe("clear-grid semantics", () => {
  it("clears blocks, wires, and calendars with the schedule", () => {
    const model = scheduledDemo();
    const cleared = clearGrid(model);

    expect(cleared.blocks).toEqual([]);
    expect(cleared.wires).toEqual([]);
    expect(cleared.schedule).toBeUndefined();
    // Undo restores the complete pre-clear model by whole-model history.
    const history = recordModelHistory(createModelHistory(), model);
    expect(undoModelHistory(history, cleared)?.model).toEqual(model);
  });

  it("is a no-op for an already empty model", () => {
    const empty = createSimulationModel();
    expect(clearGrid(empty)).toBe(empty);
  });
});

describe("cleared schedule numbers in the run payload", () => {
  it("omits a cleared horizon instead of sending 0", () => {
    const model = scheduledDemo();
    expect(createRunRequest(model).scenario?.horizonDays).toBe(30);

    const cleared = updateScheduleField(model, "horizonDays", undefined);
    const scenario = createRunRequest(cleared).scenario;
    expect(scenario).toBeDefined();
    expect("horizonDays" in (scenario ?? {})).toBe(false);
    expect(JSON.stringify(scenario)).not.toContain('"horizonDays":0');
    expect(scenario?.orders).toEqual(model.schedule?.orders);
    expect(scenario?.calendars).toEqual(model.schedule?.calendars);
  });
});

describe("schedule patch operations", () => {
  it("sets and clears an optional numeric field (blank means omit)", () => {
    const withHorizon = updateScheduleField(
      createSimulationModel(),
      "horizonDays",
      90,
    );
    expect(withHorizon.schedule).toEqual({
      horizonDays: 90,
      orders: [],
      calendars: [],
    });

    const omitted = updateScheduleField(withHorizon, "horizonDays", undefined);
    expect(omitted.schedule).toEqual({ orders: [], calendars: [] });
    expect("horizonDays" in (omitted.schedule ?? {})).toBe(false);
  });

  it("adds, updates, and removes orders by id", () => {
    const added = addScheduleOrder(createSimulationModel(), order);
    expect(added.schedule?.orders).toEqual([order]);

    const updated = updateScheduleOrder(added, "order-1", {
      item: "widget",
      dueDay: undefined,
    });
    expect(updated.schedule?.orders[0]).toEqual({
      id: "order-1",
      item: "widget",
      quantity: 2,
      releaseDay: 0,
    });
    expect("dueDay" in (updated.schedule?.orders[0] ?? {})).toBe(false);

    const removed = removeScheduleOrder(updated, "order-1");
    expect(removed.schedule?.orders).toEqual([]);
  });

  it("adds, replaces, and clears a block calendar", () => {
    const added = setScheduleCalendar(
      createSimulationModel(),
      "source",
      calendar,
    );
    expect(added.schedule?.calendars).toEqual([calendar]);

    const replaced = setScheduleCalendar(added, "source", {
      ...calendar,
      periodDays: 14,
    });
    expect(replaced.schedule?.calendars).toEqual([
      { ...calendar, periodDays: 14 },
    ]);

    const cleared = setScheduleCalendar(replaced, "source", null);
    expect(cleared.schedule?.calendars).toEqual([]);
  });

  it("creates deterministic order ids from the existing order-<n> pattern", () => {
    expect(createScheduleOrder([]).id).toBe("order-1");
    expect(
      createScheduleOrder([
        { id: "order-1", item: "x", quantity: 1, releaseDay: 0 },
        { id: "order-2", item: "x", quantity: 1, releaseDay: 0 },
      ]).id,
    ).toBe("order-3");
  });
});

describe("structured schedule validation", () => {
  it("keeps the boolean API while returning field-specific detail", () => {
    const invalid = {
      horizonDays: 0,
      orders: [{ id: "order-1", item: "", quantity: 0, releaseDay: 0 }],
      calendars: [],
    };
    expect(isScheduleValid(invalid)).toBe(false);
    const errors = getScheduleErrors(invalid);
    expect(errors.map((error) => error.field)).toEqual(
      expect.arrayContaining([
        "horizonDays",
        "orders.0.item",
        "orders.0.quantity",
      ]),
    );
    expect(formatScheduleErrors(errors)).toContain("Horizon days");
    expect(formatScheduleErrors(errors)).toContain("item");
  });

  it("reports unknown calendar blocks and out-of-period windows", () => {
    const errors = getScheduleErrors(
      {
        orders: [],
        calendars: [
          {
            blockId: "ghost",
            periodDays: 5,
            windows: [{ startDay: 4, endDay: 6 }],
          },
        ],
      },
      ["source"],
    );
    expect(errors.map((error) => error.field)).toEqual(
      expect.arrayContaining([
        "calendars.0.blockId",
        "calendars.0.windows.0",
      ]),
    );
    expect(isScheduleValid({ orders: [], calendars: [] })).toBe(true);
  });
});

describe("text-backed schedule numbers", () => {
  it("treats blank as omitted rather than zero", () => {
    expect(parseScheduleNumberField("horizonDays", "")).toEqual({
      value: undefined,
      error: null,
    });
    expect(parseScheduleNumberField("warmupDays", "   ")).toEqual({
      value: undefined,
      error: null,
    });
  });

  it("accepts in-range whole numbers and rejects 0, negatives, and text", () => {
    expect(parseScheduleNumberField("horizonDays", "365")).toEqual({
      value: 365,
      error: null,
    });
    expect(parseScheduleNumberField("seed", "0")).toEqual({
      value: 0,
      error: null,
    });
    expect(parseScheduleNumberField("horizonDays", "0").error).toMatch(
      /at least 1/,
    );
    expect(parseScheduleNumberField("horizonDays", "-2").error).toMatch(
      /at least 1/,
    );
    expect(parseScheduleNumberField("horizonDays", "1.5").error).toMatch(
      /whole number/,
    );
    expect(parseScheduleNumberField("horizonDays", "abc").error).toMatch(
      /whole number/,
    );
    expect(parseScheduleNumberField("warmupDays", "-1").error).toMatch(
      /0 or more/,
    );
    expect(parseScheduleNumberField("seed", "-1").error).toMatch(/0 or more/);
  });
});

describe("order item autocomplete source", () => {
  it("collects distinct, trimmed part items across all block parts", () => {
    const model = createDemoSimulationModel();
    expect(collectPartItems(model.blocks)).toEqual([
      "finished-widget",
      "metal-blank",
    ]);

    const withBuffer = {
      ...model,
      blocks: [
        ...model.blocks,
        {
          id: "buffer-1",
          column: 60,
          row: 64,
          config: {
            name: "Store",
            capacityPerMinute: 60,
            enabled: true,
            parts: [
              {
                type: "buffer" as const,
                item: " finished-widget ",
                capacity: 10,
                initialStock: 0,
              },
            ],
          },
        },
      ],
    };
    expect(collectPartItems(withBuffer.blocks)).toEqual([
      "finished-widget",
      "metal-blank",
    ]);
  });
});

describe("design file export/import envelope", () => {
  it("round-trips an export with orders and calendars deep-equal", () => {
    const model = scheduledDemo();
    const exported = JSON.parse(JSON.stringify(createRunRequest(model)));
    const parsed = parseDesignEnvelope(exported);

    expect(parsed?.ok).toBe(true);
    if (parsed?.ok) {
      expect(parsed.model.schedule).toEqual(model.schedule);
      expect(parsed.model.blocks).toHaveLength(model.blocks.length);
      expect(parsed.model.wires).toEqual(model.wires);
    }
  });

  it("imports a bare schematic without a schedule", () => {
    const schematic = createSchematic(createDemoSimulationModel());
    expect(parseDesignEnvelope(schematic)).toBeUndefined();
    expect(parseSchematicModel(schematic)?.schedule).toBeUndefined();

    const wrapped = parseDesignEnvelope({ schematic });
    expect(wrapped?.ok).toBe(true);
    if (wrapped?.ok) {
      expect(wrapped.model.schedule).toBeUndefined();
    }
  });

  it("rejects an envelope with an invalid schedule and applies nothing", () => {
    const model = scheduledDemo();
    const exported = JSON.parse(JSON.stringify(createRunRequest(model)));
    exported.scenario = {
      ...exported.scenario,
      calendars: [{ blockId: "ghost", periodDays: 7, windows: [] }],
    };

    const parsed = parseDesignEnvelope(exported);
    expect(parsed?.ok).toBe(false);
    if (parsed && !parsed.ok) {
      expect(parsed.reason).toMatch(/not on the grid/i);
      expect(parsed).not.toHaveProperty("model");
    }
  });
});
