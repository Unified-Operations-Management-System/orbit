import { describe, expect, it } from "vitest";
import {
  STATUS_PRESENTATION,
  buildDayIndex,
  buildStackPanels,
  deriveBufferFill,
  deriveDailyStateForBlock,
  deriveDayGridState,
  deriveJobMarkerDescriptors,
  deriveUnresolvedReferences,
  getBlockDayAggregate,
  getDayAggregates,
  getDayTicks,
  getSnapshotAtDay,
  getStacksOverTime,
  resolveBlockReference,
  resolveSnapshotBlockId,
  resolveSnapshotDay,
} from "../src/daily-state";
import type {
  DaySnapshotPayload,
  SimulationEvent,
} from "../src/run-events";

function snapshotEvent(
  seq: number,
  day: number,
  payload: DaySnapshotPayload,
): SimulationEvent {
  return { seq, time: day, type: "day_snapshot", payload };
}

function snapshot(
  overrides: Partial<DaySnapshotPayload> = {},
): DaySnapshotPayload {
  return { buffers: [], resources: [], jobs: [], ...overrides };
}

const day1 = snapshot({
  buffers: [{ buffer: "b1", item: "plate", quantity: 3 }],
  resources: [{ resource: "r1", status: "busy", current_job: "job-1" }],
  jobs: [
    {
      job: "job-1",
      order: "o1",
      next_step: "s1",
      location: "b1",
      quantity: 1,
    },
  ],
});
const day5 = snapshot({
  buffers: [{ buffer: "b1", item: "plate", quantity: 10 }],
});
const day10 = snapshot({
  buffers: [{ buffer: "b1", item: "plate", quantity: 4 }],
  resources: [{ resource: "r1", status: "idle", current_job: null }],
});

const events: SimulationEvent[] = [
  snapshotEvent(0, 1, day1),
  snapshotEvent(1, 5, day5),
  snapshotEvent(2, 10, day10),
];

describe("buildDayIndex", () => {
  it("indexes snapshot days in ascending order", () => {
    const index = buildDayIndex(events);
    expect(index.days).toEqual([1, 5, 10]);
    expect(index.byDay.get(5)).toBe(day5);
    expect(index.byDay.get(1)).toBe(day1);
  });

  it("is empty for streams without snapshots (demo)", () => {
    const demo: SimulationEvent[] = [
      {
        seq: 0,
        time: 0,
        type: "order_released",
        payload: { order: "o1", product: "widget", quantity: 1 },
      },
      {
        seq: 1,
        time: 1,
        type: "stock_changed",
        payload: { buffer: "b1", item: "plate", delta: 2, level: 2 },
      },
    ];
    const index = buildDayIndex(demo);
    expect(index.days).toEqual([]);
    expect(index.byDay.size).toBe(0);
    expect(getStacksOverTime(demo).size).toBe(0);
    expect(getSnapshotAtDay(index, 3)).toBeUndefined();
  });
});

describe("getSnapshotAtDay", () => {
  it("returns the exact-day snapshot", () => {
    const index = buildDayIndex(events);
    expect(getSnapshotAtDay(index, 5)).toBe(day5);
    expect(getSnapshotAtDay(events, 10)).toBe(day10);
  });

  it("snaps down to the nearest snapshot day at or before the request", () => {
    const index = buildDayIndex(events);
    expect(resolveSnapshotDay(index, 7)).toBe(5);
    expect(getSnapshotAtDay(index, 7)).toBe(day5);
    expect(getSnapshotAtDay(index, 99)).toBe(day10);
    expect(getSnapshotAtDay(index, 0)).toBeUndefined();
    expect(resolveSnapshotDay(index, 0)).toBeUndefined();
  });

  it("is pure: seeking 10 -> 5 equals the direct day-5 snapshot", () => {
    const index = buildDayIndex(events);
    // Simulate a seek back from day 10 to day 5, then look up again:
    // derivation depends only on the index and requested day.
    const at10 = getSnapshotAtDay(index, 10);
    const backAt5 = getSnapshotAtDay(index, 5);
    const direct5 = getSnapshotAtDay(buildDayIndex(events), 5);
    expect(at10).toBe(day10);
    expect(backAt5).toBe(day5);
    expect(backAt5).toEqual(direct5);
  });
});

describe("getStacksOverTime", () => {
  it("uses snapshot levels only, ignoring intra-day stock_changed deltas", () => {
    const stream: SimulationEvent[] = [
      snapshotEvent(0, 1, day1),
      {
        seq: 1,
        time: 1,
        type: "stock_changed",
        payload: { buffer: "b1", item: "plate", delta: 100, level: 103 },
      },
      {
        seq: 2,
        time: 3,
        type: "stock_changed",
        payload: { buffer: "b1", item: "plate", delta: -50, level: 53 },
      },
      snapshotEvent(3, 5, day5),
      snapshotEvent(4, 10, day10),
    ];
    const series = getStacksOverTime(stream);
    expect([...series.keys()]).toEqual(["b1|plate"]);
    // No double-count from stock_changed, and no forward-filled days:
    // only the snapshot days 1, 5, 10 are present.
    expect(series.get("b1|plate")).toEqual([
      { day: 1, level: 3 },
      { day: 5, level: 10 },
      { day: 10, level: 4 },
    ]);
    expect(series.get("b1|plate")).toEqual(series.get("b1|plate"));
  });

  it("separates series per buffer|item pair", () => {
    const payload = snapshot({
      buffers: [
        { buffer: "b1", item: "plate", quantity: 1 },
        { buffer: "b1", item: "bolt", quantity: 2 },
        { buffer: "b2", item: "plate", quantity: 3 },
      ],
    });
    const series = getStacksOverTime([snapshotEvent(0, 2, payload)]);
    expect(series.get("b1|plate")).toEqual([{ day: 2, level: 1 }]);
    expect(series.get("b1|bolt")).toEqual([{ day: 2, level: 2 }]);
    expect(series.get("b2|plate")).toEqual([{ day: 2, level: 3 }]);
  });
});

describe("snapshot grid derivation", () => {
  const blocks = [
    { id: "b1", config: { name: "First" } },
    { id: "b2", config: { name: "Second" } },
    { id: "machine", config: { name: "Cutter" } },
  ];

  it("derives both job markers for jobs at different locations", () => {
    const payload = snapshot({
      resources: [
        { resource: "machine/resource", status: "busy", current_job: "job-1" },
        { resource: "b2", status: "down", current_job: null },
        { resource: "First", status: "off_shift", current_job: null },
      ],
      buffers: [
        { buffer: "b1/buffer", item: "plate", quantity: 7 },
        { buffer: "b2/buffer", item: "plate", quantity: 0 },
      ],
      jobs: [
        {
          job: "job-1",
          order: "o1",
          next_step: "s1",
          location: "b1/buffer",
          quantity: 1,
        },
        {
          job: "job-2",
          order: "",
          next_step: "",
          location: "b2",
          quantity: 2,
        },
      ],
    });
    const derived = deriveDayGridState(payload, blocks);
    expect(derived.markers).toHaveLength(2);
    expect(derived.markers.map((marker) => marker.blockId)).toEqual([
      "b1",
      "b2",
    ]);
    expect(derived.jobsByBlock.get("b1")?.map((job) => job.job)).toEqual([
      "job-1",
    ]);
    expect(derived.jobsByBlock.get("b2")?.map((job) => job.job)).toEqual([
      "job-2",
    ]);
    // Resource status mapping: busy->working, down->failed, off_shift->offline.
    expect(derived.machineStates.get("machine")).toBe("working");
    expect(derived.machineStates.get("b2")).toBe("failed");
    expect(derived.machineStates.get("b1")).toBe("offline");
    expect(derived.buffersByBlock.get("b1")).toEqual([
      { buffer: "b1/buffer", item: "plate", quantity: 7 },
    ]);
  });

  it("keeps multiple jobs at one block grouped with a shared block entry", () => {
    const payload = snapshot({
      jobs: [
        { job: "j1", order: "", next_step: "", location: "b1/buffer", quantity: 1 },
        { job: "j2", order: "", next_step: "", location: "b1/pending", quantity: 1 },
      ],
    });
    const derived = deriveDayGridState(payload, blocks);
    expect(derived.markers).toHaveLength(2);
    expect(derived.jobsByBlock.get("b1")).toHaveLength(2);
  });

  it("resolves compiled buffer/resource ids by prefix to the owning block", () => {
    expect(resolveSnapshotBlockId("b1/buffer", blocks)).toBe("b1");
    expect(resolveSnapshotBlockId("b1/in", blocks)).toBe("b1");
    expect(resolveSnapshotBlockId("machine/resource", blocks)).toBe("machine");
    expect(resolveSnapshotBlockId("Cutter", blocks)).toBe("machine");
    expect(resolveSnapshotBlockId("unknown/buffer", blocks)).toBeUndefined();
  });

  it("derives per-block daily state for the inspector", () => {
    const payload = snapshot({
      buffers: [{ buffer: "b1/buffer", item: "plate", quantity: 9 }],
      resources: [
        { resource: "b1/resource", status: "busy", current_job: "job-9" },
      ],
      jobs: [
        { job: "job-9", order: "o9", next_step: "s9", location: "b1/buffer", quantity: 1 },
      ],
    });
    const state = deriveDailyStateForBlock(payload, blocks[0]);
    expect(state.buffers).toEqual([
      { buffer: "b1/buffer", item: "plate", quantity: 9 },
    ]);
    expect(state.status).toBe("busy");
    expect(state.currentJob).toBe("job-9");
    expect(state.jobs.map((job) => job.job)).toEqual(["job-9"]);

    const other = deriveDailyStateForBlock(payload, blocks[1]);
    expect(other.buffers).toEqual([]);
    expect(other.currentJob).toBeNull();
    expect(other.resource).toBeUndefined();
  });

  it("returns empty derivation for an absent snapshot", () => {
    const derived = deriveDayGridState(undefined, blocks);
    expect(derived.markers).toEqual([]);
    expect(derived.machineStates.size).toBe(0);
  });
});

describe("buildStackPanels (small multiples)", () => {
  const payload = snapshot({
    buffers: [
      { buffer: "b1", item: "plate", quantity: 3 },
      { buffer: "b1", item: "bolt", quantity: 1 },
      { buffer: "b2", item: "plate", quantity: 7 },
    ],
  });
  const stacks = getStacksOverTime([snapshotEvent(0, 1, payload)]);

  it("splits one panel per buffer|item series", () => {
    const panels = buildStackPanels(stacks);
    expect(panels.map((panel) => panel.key).sort()).toEqual([
      "b1|bolt",
      "b1|plate",
      "b2|plate",
    ]);
    const plate = panels.find((panel) => panel.key === "b1|plate");
    expect(plate).toMatchObject({ buffer: "b1", item: "plate", maxLevel: 3 });
    expect(plate?.points).toEqual([{ day: 1, level: 3 }]);
  });

  it("attaches capacity when the capacities map has an exact entry", () => {
    const panels = buildStackPanels(
      stacks,
      new Map([
        ["b1|plate", 20],
        ["b2|plate", 50],
      ]),
    );
    expect(panels.find((panel) => panel.key === "b1|plate")?.capacity).toBe(20);
    expect(panels.find((panel) => panel.key === "b2|plate")?.capacity).toBe(50);
    expect(panels.find((panel) => panel.key === "b1|bolt")?.capacity).toBeUndefined();
    // Panel scale includes the capacity line.
    expect(panels.find((panel) => panel.key === "b1|plate")?.maxLevel).toBe(20);
  });

  it("falls back to item matching for compiled buffer ids", () => {
    // Snapshot buffer "Cutter/buffer" vs editor map key "Cutter|plate".
    const compiled = getStacksOverTime([
      snapshotEvent(
        0,
        1,
        snapshot({
          buffers: [{ buffer: "Cutter/buffer", item: "plate", quantity: 2 }],
        }),
      ),
    ]);
    const panels = buildStackPanels(compiled, new Map([["Cutter|plate", 12]]));
    expect(panels).toHaveLength(1);
    expect(panels[0].capacity).toBe(12);
  });

  it("leaves capacity absent when no map entry matches", () => {
    const panels = buildStackPanels(stacks, new Map([["other|screw", 9]]));
    expect(panels.every((panel) => panel.capacity === undefined)).toBe(true);
    expect(buildStackPanels(stacks).every((panel) => panel.capacity === undefined)).toBe(
      true,
    );
  });
});

const aggregateBlocks = [
  { id: "assembler", config: { name: "Assembler" } },
  { id: "press", config: { name: "Press" } },
];

const aggregateEvents: SimulationEvent[] = [
  {
    seq: 0,
    time: 3,
    type: "stock_out",
    payload: { buffer: "assembler/buffer", item: "plate", shortfall: 2 },
  },
  {
    seq: 1,
    time: 3,
    type: "stock_out",
    payload: { buffer: "Assembler", item: "plate", shortfall: 3 },
  },
  {
    seq: 2,
    time: 3,
    type: "step_finished",
    payload: {
      job: "j1",
      step: "assembler/step",
      resource: "assembler/resource",
      good: 5,
      scrap: 1,
    },
  },
  {
    seq: 3,
    time: 4,
    type: "resource_shift",
    payload: { resource: "Press", on_shift: false },
  },
  {
    seq: 4,
    time: 4,
    type: "resource_failed",
    payload: { resource: "press/resource" },
  },
  {
    seq: 5,
    time: 4,
    type: "step_finished",
    payload: {
      job: "j2",
      step: "press/step",
      resource: "Press",
      good: 2,
      scrap: 4,
    },
  },
  {
    seq: 6,
    time: 5,
    type: "stock_out",
    payload: { buffer: "assembler/in", item: "plate", shortfall: 7 },
  },
];

describe("day aggregates", () => {
  it("counts stock-outs, scrap, shifts, and failures per day and block", () => {
    const aggregates = getDayAggregates(aggregateEvents, aggregateBlocks);

    expect(aggregates.byDay.get(3)?.get("assembler")).toEqual({
      stockOutCount: 2,
      shortfallSum: 5,
      scrapCount: 1,
      goodCount: 5,
      shiftTransitions: 0,
      failedCount: 0,
    });
    expect(aggregates.byDay.get(4)?.get("press")).toEqual({
      stockOutCount: 0,
      shortfallSum: 0,
      scrapCount: 4,
      goodCount: 2,
      shiftTransitions: 1,
      failedCount: 1,
    });
    // One event per day keeps later days isolated (no forward-fill).
    expect(getBlockDayAggregate(aggregates, 5, "assembler")).toMatchObject({
      stockOutCount: 1,
      shortfallSum: 7,
    });
    expect(getBlockDayAggregate(aggregates, 5, "press")).toBeUndefined();
  });

  it("resolves compiled ids and block-name references to the same block", () => {
    expect(resolveBlockReference("assembler/resource", aggregateBlocks)?.id).toBe(
      "assembler",
    );
    expect(resolveBlockReference("assembler/step", aggregateBlocks)?.id).toBe(
      "assembler",
    );
    expect(resolveBlockReference("assembler/buffer", aggregateBlocks)?.id).toBe(
      "assembler",
    );
    expect(resolveBlockReference("assembler/in", aggregateBlocks)?.id).toBe(
      "assembler",
    );
    expect(resolveBlockReference("Assembler", aggregateBlocks)?.id).toBe(
      "assembler",
    );
    expect(resolveBlockReference("unknown/out", aggregateBlocks)).toBeUndefined();
  });

  it("memoizes by events and blocks identity", () => {
    const first = getDayAggregates(aggregateEvents, aggregateBlocks);
    expect(getDayAggregates(aggregateEvents, aggregateBlocks)).toBe(first);
  });

  it("derives per-job markers with full order detail and distinct slots", () => {
    const payload = snapshot({
      jobs: [
        {
          job: "job-1",
          order: "o1",
          next_step: "step-2",
          location: "assembler/buffer",
          quantity: 2,
        },
        {
          job: "job-2",
          order: "o2",
          next_step: "",
          location: "Assembler",
          quantity: 3,
        },
        {
          job: "job-3",
          order: "push-widget",
          next_step: "",
          location: "ghost/buffer",
          quantity: 1,
        },
      ],
    });
    const descriptors = deriveJobMarkerDescriptors(payload, aggregateBlocks);

    expect(
      descriptors.map((descriptor) => ({
        job: descriptor.job,
        order: descriptor.order,
        orderLabel: descriptor.orderLabel,
        nextStep: descriptor.nextStep,
        quantity: descriptor.quantity,
        blockId: descriptor.blockId,
        slot: descriptor.slot,
        unresolved: descriptor.unresolved,
      })),
    ).toEqual([
      {
        job: "job-1",
        order: "o1",
        orderLabel: "o1",
        nextStep: "step-2",
        quantity: 2,
        blockId: "assembler",
        slot: 0,
        unresolved: false,
      },
      {
        job: "job-2",
        order: "o2",
        orderLabel: "o2",
        nextStep: null,
        quantity: 3,
        blockId: "assembler",
        slot: 1,
        unresolved: false,
      },
      {
        job: "job-3",
        order: "push-widget",
        orderLabel: "push",
        nextStep: null,
        quantity: 1,
        blockId: undefined,
        slot: 0,
        unresolved: true,
      },
    ]);
    expect(descriptors[0].label).toContain("next step step-2");
    expect(descriptors[0].label).toContain("2 units");
    expect(descriptors[2].label).toContain("unresolved location ghost/buffer");
  });

  it("keeps unresolved jobs and resources as warning descriptors", () => {
    const payload = snapshot({
      resources: [
        { resource: "ghost/resource", status: "idle", current_job: null },
        { resource: "assembler/resource", status: "busy", current_job: "job-1" },
      ],
      jobs: [
        {
          job: "job-3",
          order: "",
          next_step: "",
          location: "ghost/buffer",
          quantity: 1,
        },
      ],
    });
    expect(deriveUnresolvedReferences(payload, aggregateBlocks)).toEqual([
      { kind: "job", reference: "ghost/buffer", label: "job-3" },
      { kind: "resource", reference: "ghost/resource", label: "ghost/resource" },
    ]);
    expect(deriveUnresolvedReferences(undefined, aggregateBlocks)).toEqual([]);
  });
});

describe("buffer fill derivation", () => {
  const bufferBlock = {
    id: "store",
    config: {
      name: "Store",
      parts: [{ type: "buffer", item: "plate", capacity: 10 }],
    },
  };
  const synthesizedBlock = {
    id: "source",
    config: {
      name: "Source",
      parts: [
        {
          type: "source",
          item: "plate",
          quantityPerCycle: 1,
          intervalTicks: 1,
        },
      ],
    },
  };

  it("computes a clamped fill percent when capacity is known", () => {
    expect(
      deriveBufferFill(
        { buffer: "store/buffer", item: "plate", quantity: 4 },
        bufferBlock,
      ),
    ).toEqual({
      buffer: "store/buffer",
      item: "plate",
      level: 4,
      capacity: 10,
      percent: 40,
    });
    expect(
      deriveBufferFill(
        { buffer: "store/buffer", item: "plate", quantity: 25 },
        bufferBlock,
      ).percent,
    ).toBe(100);
    expect(
      deriveBufferFill(
        { buffer: "store/buffer", item: "plate", quantity: -5 },
        bufferBlock,
      ).percent,
    ).toBe(0);
  });

  it("keeps level only for synthesized buffers without a model capacity", () => {
    const fill = deriveBufferFill(
      { buffer: "source/out", item: "plate", quantity: 3 },
      synthesizedBlock,
    );
    expect(fill.level).toBe(3);
    expect(fill.capacity).toBeUndefined();
    expect(fill.percent).toBeUndefined();
  });
});

describe("getDayTicks", () => {
  it("yields 6-12 ticks for a 365-day horizon, endpoints included", () => {
    const ticks = getDayTicks(0, 365);
    expect(ticks.length).toBeGreaterThanOrEqual(6);
    expect(ticks.length).toBeLessThanOrEqual(12);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(365);
    // Intermediate ticks exist (not min/max only) and are ascending.
    expect(ticks.length).toBeGreaterThan(2);
    expect([...ticks]).toEqual([...ticks].sort((a, b) => a - b));
  });

  it("handles short spans and a single day", () => {
    expect(getDayTicks(4, 4)).toEqual([4]);
    const short = getDayTicks(0, 3);
    expect(short[0]).toBe(0);
    expect(short[short.length - 1]).toBe(3);
    expect(getDayTicks(10, 2)).toEqual([]);
  });
});

describe("STATUS_PRESENTATION", () => {
  it("gives every snapshot status a glyph and a label (never color-alone)", () => {
    const snapshotStatuses = ["idle", "busy", "down", "off_shift"] as const;
    for (const status of snapshotStatuses) {
      const presentation = STATUS_PRESENTATION[status];
      expect(presentation.glyph.length).toBeGreaterThan(0);
      expect(presentation.label.length).toBeGreaterThan(0);
    }
    // Distinct labels so text alone distinguishes every snapshot status.
    const labels = snapshotStatuses.map((status) => STATUS_PRESENTATION[status].label);
    expect(new Set(labels).size).toBe(snapshotStatuses.length);
    expect(STATUS_PRESENTATION.warning.label).toBeTruthy();
    expect(STATUS_PRESENTATION.error.label).toBeTruthy();
    expect(STATUS_PRESENTATION.completed.label).toBeTruthy();
  });
});
