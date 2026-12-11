import { describe, expect, it } from "vitest";
import {
  deriveOrderBoard,
  derivePushProduction,
  deriveResults,
  deriveScrapYield,
  deriveStockOuts,
  deriveThroughputSeries,
  deriveUtilization,
  deriveWipSeries,
  formatMegabytes,
  getBudgetFillPercent,
  getBudgetTone,
  getWipAtDay,
  preferRunKpis,
  preferUtilization,
  RUN_OUTPUT_BUDGET_BYTES,
} from "../src/analytics";
import type {
  DaySnapshotPayload,
  RunSummaryPayload,
  SimulationEvent,
} from "../src/run-events";
import type { SimulationSchedule } from "../src/simulation-model";

let nextSeq = 0;

function event(
  time: number,
  type: SimulationEvent["type"],
  payload: unknown,
): SimulationEvent {
  return {
    seq: nextSeq++,
    time,
    type,
    payload,
  } as unknown as SimulationEvent;
}

function snapshot(
  day: number,
  payload: Partial<DaySnapshotPayload>,
): SimulationEvent {
  return event(day, "day_snapshot", {
    buffers: [],
    resources: [],
    jobs: [],
    ...payload,
  });
}

function resource(
  name: string,
  status: "idle" | "busy" | "down" | "off_shift",
): DaySnapshotPayload["resources"][number] {
  return {
    resource: name,
    status,
    current_job: status === "busy" ? `${name}-job` : null,
  };
}

function job(
  id: string,
  order: string,
  quantity = 1,
): DaySnapshotPayload["jobs"][number] {
  return {
    job: id,
    order,
    next_step: "step-1",
    location: "line",
    quantity,
  };
}

const schedule: SimulationSchedule = {
  horizonDays: 30,
  warmupDays: 0,
  orders: [
    { id: "o1", item: "widget", quantity: 10, releaseDay: 0, dueDay: 5 },
    { id: "o2", item: "widget", quantity: 4, releaseDay: 1, dueDay: 3 },
    { id: "o3", item: "gadget", quantity: 2, releaseDay: 20, dueDay: 25 },
    { id: "o4", item: "widget", quantity: 7, releaseDay: 2, dueDay: 6 },
    { id: "o5", item: "widget", quantity: 1, releaseDay: 2, dueDay: 3 },
  ],
  calendars: [],
};

// Ordered by time like the real parser output.
const events: SimulationEvent[] = [
  event(0, "order_released", {
    order: "o1",
    product: "widget",
    quantity: 10,
  }),
  event(1, "order_released", {
    order: "o2",
    product: "widget",
    quantity: 4,
  }),
  event(2, "order_released", {
    order: "o4",
    product: "widget",
    quantity: 7,
  }),
  event(2, "order_released", {
    order: "o5",
    product: "widget",
    quantity: 1,
  }),
  event(3, "job_created", { job: "j1", order: "o1", quantity: 10 }),
  event(3, "job_created", { job: "jp1", order: "push-widget", quantity: 3 }),
  event(3, "step_finished", {
    job: "j1",
    step: "step-1",
    resource: "Cutter",
    good: 8,
    scrap: 2,
  }),
  // o1 completes before its due day: not late.
  event(4, "order_completed", { order: "o1", quantity: 10, late: false }),
  event(4, "step_finished", {
    job: "j1",
    step: "step-2",
    resource: "Packer",
    good: 5,
    scrap: 0,
  }),
  // o2 completes after its due day and the wire marks it late.
  event(5, "order_completed", { order: "o2", quantity: 4, late: true }),
  event(5, "stock_out", { buffer: "Cutter/out", item: "widget", shortfall: 3 }),
  // o5's event late flag is authoritative: false even though due day passed.
  event(6, "order_completed", { order: "o5", quantity: 1, late: false }),
  event(6, "stock_out", { buffer: "Cutter/out", item: "widget", shortfall: 1 }),
  event(7, "order_cancelled", { order: "o4" }),
  event(7, "stock_out", { buffer: "line", item: "gadget", shortfall: 2 }),
  // Event-only order (no schedule entry) still open at end of stream.
  event(8, "order_released", {
    order: "o6",
    product: "widget",
    quantity: 2,
  }),
  event(9, "job_created", { job: "jp2", order: "push-widget", quantity: 2 }),
  event(9, "job_created", { job: "jp3", order: "push-gadget", quantity: 1 }),
  snapshot(10, {
    resources: [resource("Cutter", "busy"), resource("Packer", "idle")],
    jobs: [job("job-a", "o1"), job("job-b", "push-widget")],
  }),
  snapshot(11, {
    resources: [resource("Cutter", "down"), resource("Packer", "busy")],
    jobs: [],
  }),
  snapshot(12, {
    resources: [resource("Cutter", "off_shift"), resource("Packer", "idle")],
    jobs: [
      job("job-c", "o2"),
      job("job-d", "o2"),
      job("job-e", "o4"),
      job("job-f", "o5"),
    ],
  }),
  snapshot(13, {
    resources: [resource("Cutter", "busy"), resource("Packer", "busy")],
    jobs: [job("job-g", "o6")],
  }),
];

describe("orders board (AE4)", () => {
  const results = deriveResults(events, schedule);

  it("lists every order with wire quantities, status, and late flags", () => {
    expect(results.orders.map((row) => row.id)).toEqual([
      "o1",
      "o2",
      "o4",
      "o5",
      "o6",
      "o3",
    ]);
    const byId = new Map(results.orders.map((row) => [row.id, row]));

    expect(byId.get("o1")).toMatchObject({
      item: "widget",
      quantity: 10,
      releaseDay: 0,
      dueDay: 5,
      status: "completed",
      fulfilledQuantity: 10,
      completedDay: 4,
      late: false,
      dueDayLate: false,
      scheduled: true,
    });
    expect(byId.get("o2")).toMatchObject({
      quantity: 4,
      status: "completed-late",
      fulfilledQuantity: 4,
      completedDay: 5,
      late: true,
      dueDayLate: true,
    });
    expect(byId.get("o4")).toMatchObject({
      status: "cancelled",
      fulfilledQuantity: 0,
    });
    // Event late flag wins over the due-day cross-check.
    expect(byId.get("o5")).toMatchObject({
      status: "completed",
      late: false,
      dueDayLate: true,
      completedDay: 6,
    });
    expect(byId.get("o6")).toMatchObject({
      item: "widget",
      quantity: 2,
      releaseDay: 8,
      status: "open",
      fulfilledQuantity: 0,
      scheduled: false,
    });
    expect(byId.get("o3")).toMatchObject({
      status: "pending",
      releaseDay: 20,
      dueDay: 25,
      fulfilledQuantity: 0,
      scheduled: true,
    });
  });

  it("totals statuses over the board", () => {
    expect(results.orderTotals).toEqual({
      completed: 3,
      late: 1,
      open: 1,
      pending: 1,
      cancelled: 1,
    });
  });
});

describe("push production", () => {
  it("counts push-* jobs separately from real orders", () => {
    const results = deriveResults(events, schedule);
    expect(results.pushProduction).toEqual([
      { item: "gadget", jobs: 1, quantity: 1 },
      { item: "widget", jobs: 2, quantity: 5 },
    ]);
    // Push jobs never appear on the customer order board.
    expect(results.orders.map((row) => row.id)).not.toContain("push-widget");
  });
});

describe("scrap, yield, and stock-outs", () => {
  it("sums step output per resource as emitted", () => {
    expect(deriveScrapYield(events)).toEqual({
      goodUnits: 13,
      scrapUnits: 2,
      totalUnits: 15,
      scrapPercent: (2 / 15) * 100,
      yieldPercent: 100 - (2 / 15) * 100,
      resources: [
        { resource: "Cutter", good: 8, scrap: 2, scrapPercent: 20 },
        { resource: "Packer", good: 5, scrap: 0, scrapPercent: 0 },
      ],
    });
  });

  it("counts stock-outs and sums shortfall per buffer/item", () => {
    expect(deriveStockOuts(events)).toEqual({
      count: 3,
      shortfall: 6,
      buffers: [
        {
          buffer: "Cutter/out",
          item: "widget",
          count: 2,
          shortfall: 4,
        },
        { buffer: "line", item: "gadget", count: 1, shortfall: 2 },
      ],
    });
  });
});

describe("utilization and WIP from snapshots", () => {
  it("derives day fractions that sum to 1 per resource", () => {
    const utilization = deriveUtilization(events);
    expect(utilization.map((entry) => entry.resource)).toEqual([
      "Cutter",
      "Packer",
    ]);
    const cutter = utilization[0];
    expect(cutter).toMatchObject({
      snapshotDays: 4,
      busyDays: 2,
      downDays: 1,
      offShiftDays: 1,
      idleDays: 0,
    });
    expect(cutter.busyFraction).toBe(0.5);
    const fractions = [
      cutter.busyFraction,
      cutter.downFraction,
      cutter.offShiftFraction,
      cutter.idleFraction,
    ];
    expect(
      fractions.reduce((total, fraction) => total + fraction, 0),
    ).toBeCloseTo(1);

    const packer = utilization[1];
    expect(packer.snapshotDays).toBe(4);
    expect(
      packer.busyFraction +
        packer.downFraction +
        packer.offShiftFraction +
        packer.idleFraction,
    ).toBeCloseTo(1);
  });

  it("reports WIP and throughput series by day", () => {
    expect(deriveWipSeries(events)).toEqual([
      { day: 10, jobs: 2 },
      { day: 11, jobs: 0 },
      { day: 12, jobs: 4 },
      { day: 13, jobs: 1 },
    ]);
    expect(deriveThroughputSeries(events)).toEqual([
      { day: 3, completedOrders: 0, goodUnits: 8 },
      { day: 4, completedOrders: 1, goodUnits: 5 },
      { day: 5, completedOrders: 1, goodUnits: 0 },
      { day: 6, completedOrders: 1, goodUnits: 0 },
    ]);
  });

  it("looks up WIP at a playback day by floor snapping", () => {
    const series = deriveWipSeries(events);
    expect(getWipAtDay(series, 9)).toBeUndefined();
    expect(getWipAtDay(series, 10)).toBe(2);
    expect(getWipAtDay(series, 11.9)).toBe(0);
    expect(getWipAtDay(series, 99)).toBe(1);
  });
});

describe("warmup window", () => {
  const warmupSchedule: SimulationSchedule = {
    horizonDays: 30,
    warmupDays: 10,
    orders: [
      {
        id: "w-pending",
        item: "gadget",
        quantity: 1,
        releaseDay: 15,
        dueDay: 20,
      },
      {
        id: "w-pre-complete",
        item: "widget",
        quantity: 4,
        releaseDay: 2,
        dueDay: 3,
      },
      {
        id: "w-in-complete",
        item: "widget",
        quantity: 3,
        releaseDay: 5,
        dueDay: 9,
      },
      {
        id: "w-open",
        item: "widget",
        quantity: 2,
        releaseDay: 4,
        dueDay: 25,
      },
    ],
    calendars: [],
  };

  const warmupEvents: SimulationEvent[] = [
    event(2, "order_released", {
      order: "w-pre-complete",
      product: "widget",
      quantity: 4,
    }),
    event(3, "job_created", { job: "jp-old", order: "push-widget", quantity: 99 }),
    event(4, "order_released", {
      order: "w-open",
      product: "widget",
      quantity: 2,
    }),
    event(5, "order_released", {
      order: "w-in-complete",
      product: "widget",
      quantity: 3,
    }),
    // Warmup-period output is excluded from aggregates.
    event(5, "step_finished", {
      job: "j-old",
      step: "step-1",
      resource: "Cutter",
      good: 100,
      scrap: 10,
    }),
    event(5, "stock_out", {
      buffer: "line",
      item: "widget",
      shortfall: 50,
    }),
    event(6, "order_completed", {
      order: "w-pre-complete",
      quantity: 4,
      late: false,
    }),
    // Measured-window output.
    event(10, "step_finished", {
      job: "j-new",
      step: "step-1",
      resource: "Cutter",
      good: 5,
      scrap: 5,
    }),
    event(11, "order_completed", {
      order: "w-in-complete",
      quantity: 3,
      late: true,
    }),
    event(11, "stock_out", {
      buffer: "line",
      item: "widget",
      shortfall: 4,
    }),
    event(12, "step_finished", {
      job: "j-new",
      step: "step-2",
      resource: "Cutter",
      good: 10,
      scrap: 0,
    }),
    event(12, "job_created", {
      job: "jp-new",
      order: "push-widget",
      quantity: 6,
    }),
    snapshot(5, { resources: [resource("Cutter", "busy")], jobs: [job("j1", "o1")] }),
    snapshot(10, { resources: [resource("Cutter", "down")], jobs: [job("j2", "o2"), job("j3", "o2")] }),
    snapshot(12, { resources: [resource("Cutter", "idle")], jobs: [] }),
  ];

  const results = deriveResults(warmupEvents, warmupSchedule, {
    warmupDays: 10,
  });

  it("excludes warmup-day events and snapshots from aggregates", () => {
    expect(results.warmupDays).toBe(10);
    expect(results.scrap).toMatchObject({
      goodUnits: 15,
      scrapUnits: 5,
      totalUnits: 20,
      scrapPercent: 25,
    });
    expect(results.stockOuts).toMatchObject({ count: 1, shortfall: 4 });
    expect(results.pushProduction).toEqual([
      { item: "widget", jobs: 1, quantity: 6 },
    ]);
    expect(results.throughputSeries).toEqual([
      { day: 10, completedOrders: 0, goodUnits: 5 },
      { day: 11, completedOrders: 1, goodUnits: 0 },
      { day: 12, completedOrders: 0, goodUnits: 10 },
    ]);
    expect(results.utilization).toEqual([
      {
        resource: "Cutter",
        snapshotDays: 2,
        busyDays: 0,
        downDays: 1,
        offShiftDays: 0,
        idleDays: 1,
        busyFraction: 0,
        downFraction: 0.5,
        offShiftFraction: 0,
        idleFraction: 0.5,
      },
    ]);
    expect(results.wipSeries).toEqual([
      { day: 10, jobs: 2 },
      { day: 12, jobs: 0 },
    ]);
  });

  it("drops orders resolved before the window but keeps backlog and pending", () => {
    expect(results.orders.map((row) => row.id)).toEqual([
      "w-open",
      "w-in-complete",
      "w-pending",
    ]);
    expect(results.orderTotals).toEqual({
      completed: 1,
      late: 1,
      open: 1,
      pending: 1,
      cancelled: 0,
    });
  });
});

describe("demo streams (no snapshots)", () => {
  const demoEvents: SimulationEvent[] = [
    event(0, "order_released", {
      order: "order-001",
      product: "widget",
      quantity: 3,
    }),
    event(0, "job_created", {
      job: "job-001",
      order: "order-001",
      quantity: 3,
    }),
    event(2, "step_finished", {
      job: "job-001",
      step: "step-1",
      resource: "Cutter",
      good: 3,
      scrap: 0,
    }),
    event(4, "order_completed", {
      order: "order-001",
      quantity: 3,
      late: false,
    }),
  ];

  it("returns event-derived data only and empty snapshot-derived series", () => {
    const demo = deriveResults(demoEvents);
    expect(demo.orders).toHaveLength(1);
    expect(demo.orders[0]).toMatchObject({
      status: "completed",
      fulfilledQuantity: 3,
    });
    expect(demo.scrap.goodUnits).toBe(3);
    expect(demo.throughputSeries).toEqual([
      { day: 2, completedOrders: 0, goodUnits: 3 },
      { day: 4, completedOrders: 1, goodUnits: 0 },
    ]);
    // No fabricated WIP/utilization values without snapshots.
    expect(demo.wipSeries).toEqual([]);
    expect(demo.utilization).toEqual([]);
    expect(getWipAtDay(demo.wipSeries, 4)).toBeUndefined();
  });
});

describe("derivation purity and memoization", () => {
  it("returns the cached result for the same events/schedule/window identity", () => {
    const window = { warmupDays: 0 };
    const first = deriveResults(events, schedule, window);
    const second = deriveResults(events, schedule, window);
    expect(second).toBe(first);

    const warmed = deriveResults(events, schedule, { warmupDays: 10 });
    expect(warmed).not.toBe(first);
  });

  it("keeps sub-derivations pure and independent of list identity", () => {
    const board = deriveOrderBoard(events, schedule);
    expect(board.rows).toEqual(deriveOrderBoard([...events], { ...schedule }).rows);
    expect(derivePushProduction(events)).toEqual(
      derivePushProduction([...events]),
    );
  });
});

const backendSummary: RunSummaryPayload = {
  kpis: {
    windowStart: 0,
    windowEnd: 30,
    products: [
      {
        product: "widget",
        completed: 11,
        throughputPerTick: 0.37,
        meanCycleTime: 4.2,
        p95CycleTime: 7.8,
      },
    ],
    resources: [
      {
        resource: "Cutter",
        utilization: 0.72,
        downtimeFraction: 0.08,
        jobsProcessed: 11,
      },
    ],
    buffers: [
      { buffer: "Cutter/in", meanLevel: 3.4, maxLevel: 8, meanWait: 1.9 },
    ],
    meanWip: 5.6,
    ordersCompleted: 11,
    ordersLate: 2,
    stockoutEvents: 4,
  },
  meta: {
    seed: 1,
    horizonDays: 30,
    warmupDays: 0,
    eventsProcessed: 120,
    modelHash: "0123456789abcdef",
    scenarioHash: "fedcba9876543210",
    libraryVersion: "1.0.0",
  },
};

describe("backend KPI preference", () => {
  it("prefers summary values for whole-run tiles when present", () => {
    const results = deriveResults(events, schedule);
    const preferred = preferRunKpis(results, backendSummary);
    expect(preferred.source).toBe("backend");
    expect(preferred.ordersCompleted).toBe(11);
    expect(preferred.ordersLate).toBe(2);
    expect(preferred.stockoutEvents).toBe(4);
    expect(preferred.meanWip).toBe(5.6);
    expect(preferred.products).toEqual(backendSummary.kpis.products);
    expect(preferred.buffers).toEqual(backendSummary.kpis.buffers);
    expect(preferred.meta).toEqual(backendSummary.meta);
    // Per-day series stay client-derived (summary is whole-window only).
    expect(results.throughputSeries.length).toBeGreaterThan(0);
    expect(results.wipSeries.length).toBeGreaterThan(0);
  });

  it("falls back to derivations for demo/pre-U8 streams", () => {
    const results = deriveResults(events, schedule);
    const preferred = preferRunKpis(results);
    expect(preferred.source).toBe("derived");
    expect(preferred.ordersCompleted).toBe(results.orderTotals.completed);
    expect(preferred.ordersLate).toBe(results.orderTotals.late);
    expect(preferred.stockoutEvents).toBe(results.stockOuts.count);
    expect(preferred.meanWip).toBeUndefined();
    expect(preferred.products).toEqual([]);
  });

  it("prefers backend utilization/downtime and keeps derived snapshot extras", () => {
    const results = deriveResults(events, schedule);
    const preferred = preferUtilization(results, backendSummary);
    expect(preferred).toHaveLength(1);
    expect(preferred[0]).toEqual({
      resource: "Cutter",
      utilization: 0.72,
      downtimeFraction: 0.08,
      jobsProcessed: 11,
      snapshotDays: results.utilization[0].snapshotDays,
      offShiftFraction: results.utilization[0].offShiftFraction,
      idleFraction: results.utilization[0].idleFraction,
      source: "backend",
    });
    expect(preferUtilization(results)).toEqual(
      results.utilization.map((entry) => ({
        resource: entry.resource,
        utilization: entry.busyFraction,
        downtimeFraction: entry.downFraction,
        snapshotDays: entry.snapshotDays,
        offShiftFraction: entry.offShiftFraction,
        idleFraction: entry.idleFraction,
        source: "derived",
      })),
    );
  });
});

describe("budget meter bands", () => {
  it("uses green below 50%, amber below 85%, red from 85%", () => {
    const cases: Array<[number, string]> = [
      [49, "green"],
      [50, "amber"],
      [84, "amber"],
      [85, "red"],
      [100, "red"],
      [101, "red"],
    ];
    for (const [percent, tone] of cases) {
      expect(getBudgetTone(percent, 100)).toBe(tone);
    }
    expect(getBudgetTone(RUN_OUTPUT_BUDGET_BYTES / 2)).toBe("amber");
  });

  it("clamps the fill and formats MB with one decimal", () => {
    expect(getBudgetFillPercent(0, 100)).toBe(0);
    expect(getBudgetFillPercent(50, 100)).toBe(50);
    expect(getBudgetFillPercent(150, 100)).toBe(100);
    expect(formatMegabytes(4.25 * 1024 * 1024)).toBe("4.3 MB");
    expect(formatMegabytes(RUN_OUTPUT_BUDGET_BYTES)).toBe("16.0 MB");
  });
});
