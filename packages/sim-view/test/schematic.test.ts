import { describe, expect, it } from "vitest";
import { createRunRequest, createSchematic } from "../src/schematic";
import {
  createDemoSimulationModel,
  type SimulationSchedule,
} from "../src/simulation-model";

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
  ],
  calendars: [
    {
      blockId: "source",
      periodDays: 7,
      windows: [{ startDay: 0, endDay: 5 }],
    },
  ],
};

describe("createRunRequest", () => {
  it("omits the scenario key entirely when the model has no schedule", () => {
    const model = createDemoSimulationModel();
    const request = createRunRequest(model);

    expect(Object.keys(request)).toEqual(["schematic"]);
    expect("scenario" in request).toBe(false);
    expect(request.schematic).toEqual(createSchematic(model));
    expect(JSON.stringify(request)).not.toContain("scenario");
  });

  it("wraps the schematic and schedule in a run envelope", () => {
    const model = {
      ...createDemoSimulationModel(),
      schedule: validSchedule,
    };
    const request = createRunRequest(model);

    expect(request).toEqual({
      schematic: createSchematic(model),
      scenario: validSchedule,
    });
    // The schematic itself never carries the schedule.
    expect(JSON.stringify(request.schematic)).not.toContain("scenario");
    expect(JSON.stringify(request.schematic)).not.toContain("horizonDays");
  });

  it("preserves partial schedule fields and omits undefined fields", () => {
    const model = {
      ...createDemoSimulationModel(),
      schedule: {
        seed: 42,
        orders: [
          {
            id: "o-1",
            item: "plate",
            quantity: 1,
            releaseDay: 0,
            dueDay: undefined,
            priority: undefined,
          },
        ],
        calendars: [],
      } satisfies SimulationSchedule,
    };
    const request = createRunRequest(model);

    expect(request.scenario).toEqual({
      seed: 42,
      orders: [{ id: "o-1", item: "plate", quantity: 1, releaseDay: 0 }],
      calendars: [],
    });
    expect(Object.keys(request.scenario ?? {})).toEqual([
      "seed",
      "orders",
      "calendars",
    ]);
    const order = request.scenario?.orders[0] ?? {};
    expect("dueDay" in order).toBe(false);
    expect("priority" in order).toBe(false);
    // JSON-clean: no undefined values leak into the serialized body.
    expect(JSON.stringify(request)).not.toContain("undefined");
  });

  it("keeps createSchematic schematic-only even with a schedule", () => {
    const model = {
      ...createDemoSimulationModel(),
      schedule: validSchedule,
    };
    const schematic = createSchematic(model);

    expect(Object.keys(schematic)).toEqual([
      "schemaVersion",
      "grid",
      "blocks",
      "connections",
    ]);
  });
});
