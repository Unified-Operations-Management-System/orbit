import { describe, expect, it } from "vitest";
import {
  parseEditorStorage,
  serializeEditorStorage,
} from "../src/editor-storage";
import {
  createDemoSimulationModel,
  createSimulationModel,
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

function storageWithSchedule(schedule: unknown): string {
  const model = createDemoSimulationModel();
  return JSON.stringify({
    model: { ...model, schedule },
    templates: [],
    parts: [],
  });
}

describe("editor storage schedule persistence", () => {
  it("round-trips a model schedule through serialize and parse", () => {
    const model = {
      ...createDemoSimulationModel(),
      schedule: validSchedule,
    };
    const loaded = parseEditorStorage(
      serializeEditorStorage({ model, templates: [], parts: [] }),
    );

    expect(loaded?.model.schedule).toEqual(validSchedule);
    expect(loaded?.model.blocks).toEqual(model.blocks);
    expect(loaded?.model.wires).toEqual(model.wires);
  });

  it("loads legacy storage without a schedule as schedule-undefined", () => {
    const model = createDemoSimulationModel();
    const legacy = JSON.stringify({ model, templates: [], parts: [] });
    const loaded = parseEditorStorage(legacy);

    expect(loaded).toBeDefined();
    expect(loaded?.model.schedule).toBeUndefined();
    expect(loaded?.model.blocks).toEqual(model.blocks);
  });

  it("rejects storage whose schedule is present but invalid", () => {
    const invalidSchedules: Array<[string, unknown]> = [
      ["horizon zero", { ...validSchedule, horizonDays: 0 }],
      [
        "warmup at horizon",
        { ...validSchedule, horizonDays: 5, warmupDays: 5 },
      ],
      [
        "releaseDay at horizon",
        {
          ...validSchedule,
          orders: [{ id: "o-1", item: "plate", quantity: 1, releaseDay: 5 }],
        },
      ],
      [
        "dueDay before releaseDay",
        {
          ...validSchedule,
          orders: [
            {
              id: "o-1",
              item: "plate",
              quantity: 1,
              releaseDay: 2,
              dueDay: 1,
            },
          ],
        },
      ],
      [
        "calendar window beyond period",
        {
          ...validSchedule,
          calendars: [
            {
              blockId: "source",
              periodDays: 7,
              windows: [{ startDay: 0, endDay: 8 }],
            },
          ],
        },
      ],
      [
        "duplicate order ids",
        {
          ...validSchedule,
          orders: [
            { id: "o-1", item: "plate", quantity: 1, releaseDay: 0 },
            { id: "o-1", item: "plate", quantity: 1, releaseDay: 1 },
          ],
        },
      ],
      [
        "calendar for unknown block",
        {
          ...validSchedule,
          calendars: [
            {
              blockId: "missing",
              periodDays: 7,
              windows: [{ startDay: 0, endDay: 5 }],
            },
          ],
        },
      ],
      [
        "duplicate calendar blockIds",
        {
          ...validSchedule,
          calendars: [
            validSchedule.calendars[0],
            validSchedule.calendars[0],
          ],
        },
      ],
      ["null schedule", null],
      ["negative quantity", {
        ...validSchedule,
        orders: [{ id: "o-1", item: "plate", quantity: -1, releaseDay: 0 }],
      }],
    ];

    for (const [label, schedule] of invalidSchedules) {
      expect(
        parseEditorStorage(storageWithSchedule(schedule)),
        label,
      ).toBeUndefined();
    }
  });

  it("loads an empty model with a valid schedule", () => {
    const empty = createSimulationModel();
    const loaded = parseEditorStorage(
      serializeEditorStorage({
        model: { ...empty, schedule: validSchedule },
        templates: [],
        parts: [],
      }),
    );
    // Calendar references "source", which the empty model does not have,
    // so the whole storage is invalid rather than dropping the calendar.
    expect(loaded).toBeUndefined();
  });
});
