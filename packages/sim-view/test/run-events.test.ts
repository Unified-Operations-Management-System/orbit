import { describe, expect, it } from "vitest";
import {
  advancePlayback,
  createPlaybackState,
  getPlayedEvents,
  isSimulationEvent,
  parseSimulationEventStream,
  parseSimulationRunResult,
  PLAYBACK_TICKS_PER_SECOND,
  seekPlayback,
  setPlaybackPlaying,
  setPlaybackSpeed,
} from "../src/run-events";

describe("simulation event contract", () => {
  it("accepts a complete event record", () => {
    expect(
      isSimulationEvent({
        seq: 4,
        time: 12,
        type: "step_finished",
        payload: {
          job: "job-1",
          step: "step-1",
          resource: "machine-1",
          good: 9,
          scrap: 1,
        },
      }),
    ).toBe(true);
  });

  it("rejects malformed, unsafe, and unknown event records", () => {
    const invalidEvents = [
      {
        seq: Number.MAX_SAFE_INTEGER + 1,
        time: 0,
        type: "order_cancelled",
        payload: { order: "order-1" },
      },
      {
        seq: 0,
        time: 0,
        type: "order_cancelled",
        payload: { order: "order-1", extra: true },
      },
      {
        seq: 0,
        time: 0,
        type: "not_an_event",
        payload: {},
      },
      {
        seq: 0,
        time: 0,
        type: "toString",
        payload: {},
      },
      {
        seq: 0,
        time: 0,
        type: "resource_shift",
        payload: { resource: "machine-1", on_shift: "yes" },
      },
    ];

    for (const event of invalidEvents) {
      expect(isSimulationEvent(event)).toBe(false);
    }
  });

  it("parses every ordered NDJSON record and tolerates blank lines", () => {
    const stream = [
      JSON.stringify({
        seq: 0,
        time: 0,
        type: "order_released",
        payload: { order: "order-1", product: "item-1", quantity: 3 },
      }),
      "",
      JSON.stringify({
        seq: 1,
        time: 2,
        type: "order_completed",
        payload: { order: "order-1", quantity: 3, late: false },
      }),
    ].join("\n");

    expect(parseSimulationEventStream(stream)).toHaveLength(2);
    expect(parseSimulationEventStream("")).toEqual([]);
  });

  it("rejects invalid records and non-increasing sequence numbers", () => {
    expect(() => parseSimulationEventStream('{"seq":')).toThrow(
      "invalid NDJSON on line 1",
    );

    const event = {
      seq: 1,
      time: 0,
      type: "order_cancelled",
      payload: { order: "order-1" },
    };
    expect(() =>
      parseSimulationEventStream(`${JSON.stringify(event)}\n${JSON.stringify(event)}`),
    ).toThrow("sequence is not increasing on line 2");
  });

  it("parses API results and rejects invalid event ordering", () => {
    const first = {
      seq: 1,
      time: 10,
      type: "order_cancelled",
      payload: { order: "order-1" },
    };
    const second = {
      seq: 2,
      time: 20,
      type: "order_cancelled",
      payload: { order: "order-2" },
    };

    expect(
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [first],
      }),
    ).toEqual({ status: "completed", source: "simulator", events: [first] });
    expect(
      parseSimulationRunResult({
        status: "completed",
        source: "demo",
        events: [],
      }).events,
    ).toEqual([]);
    expect(
      parseSimulationRunResult({
        status: "completed",
        source: "demo",
        events: [first],
      }).source,
    ).toBe("demo");
    expect(() =>
      parseSimulationRunResult({
        status: "failed",
        source: "simulator",
        events: [],
      }),
    ).toThrow("invalid response");
    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [second, first],
      }),
    ).toThrow("ordered by sequence");
    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        source: "demo",
        events: [
          { ...first, seq: 1, time: 20 },
          { ...second, seq: 2, time: 10 },
        ],
      }),
    ).toThrow("ordered by time");
  });

  it("rejects unknown or missing run provenance", () => {
    for (const source of ["cached", "sample", "", 42, null, undefined]) {
      expect(() =>
        parseSimulationRunResult({ status: "completed", source, events: [] }),
      ).toThrow("invalid response");
    }
    expect(() =>
      parseSimulationRunResult({ status: "completed", events: [] }),
    ).toThrow("invalid response");
    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [],
        extra: true,
      }),
    ).toThrow("invalid response");
  });

  it("advances playback by simulation time and stops at the last event", () => {
    const events = [
      {
        seq: 0,
        time: 1,
        type: "order_cancelled",
        payload: { order: "order-1" },
      },
      {
        seq: 1,
        time: 2,
        type: "order_cancelled",
        payload: { order: "order-2" },
      },
      {
        seq: 2,
        time: 3,
        type: "order_cancelled",
        payload: { order: "order-3" },
      },
    ] as const;
    let playback = createPlaybackState([...events]);
    expect(playback.currentTime).toBe(0);
    expect(playback.eventIndex).toBe(0);

    // 1 tick (day) per second at 1x; at 2x, 1000ms advances 2 days.
    playback = setPlaybackSpeed(playback, 2);
    playback = setPlaybackPlaying(playback, true);
    playback = advancePlayback(playback, 1000);
    expect(playback.currentTime).toBe(2);
    expect(playback.eventIndex).toBe(2);
    expect(playback.isPlaying).toBe(true);

    playback = advancePlayback(playback, 1000);
    expect(playback.currentTime).toBe(3);
    expect(playback.eventIndex).toBe(3);
    expect(playback.isPlaying).toBe(false);
  });

  it("advances exactly one day per second at 1x", () => {
    const events = [
      {
        seq: 0,
        time: 5,
        type: "order_cancelled",
        payload: { order: "order-1" },
      },
    ] as const;
    let playback = createPlaybackState([...events]);
    playback = setPlaybackPlaying(playback, true);
    playback = advancePlayback(playback, 1000);
    expect(playback.currentTime).toBe(1);
    expect(PLAYBACK_TICKS_PER_SECOND).toBe(1);
  });

  it("seeks, pauses, and restarts playback safely", () => {
    const events = [
      {
        seq: 0,
        time: 10,
        type: "order_cancelled",
        payload: { order: "order-1" },
      },
      {
        seq: 1,
        time: 20,
        type: "order_cancelled",
        payload: { order: "order-2" },
      },
    ] as const;
    const playback = createPlaybackState([...events]);
    const sought = seekPlayback(playback, 15);
    expect(sought.currentTime).toBe(15);
    expect(sought.eventIndex).toBe(1);
    expect(sought.isPlaying).toBe(false);

    const end = seekPlayback(sought, 100);
    expect(end.currentTime).toBe(20);
    expect(end.eventIndex).toBe(2);
    const restarted = setPlaybackPlaying(end, true);
    expect(restarted.currentTime).toBe(0);
    expect(restarted.isPlaying).toBe(true);
    expect(() => setPlaybackSpeed(restarted, 3)).toThrow(
      "Unsupported playback speed",
    );
    expect(() => seekPlayback(playback, Number.NaN)).toThrow(
      "Playback time must be finite",
    );
  });

  it("keeps an empty run paused with no replayed events", () => {
    const playback = createPlaybackState([]);
    expect(playback.eventIndex).toBe(0);
    expect(getPlayedEvents(playback)).toEqual([]);
    expect(setPlaybackPlaying(playback, true).isPlaying).toBe(false);
    expect(advancePlayback(playback, 1000)).toEqual(playback);
  });

  it("accepts a valid day_snapshot event", () => {
    const event = {
      seq: 4,
      time: 12,
      type: "day_snapshot",
      payload: {
        buffers: [{ buffer: "b1", item: "plate", quantity: 3 }],
        resources: [
          { resource: "r1", status: "busy", current_job: "job-1" },
          { resource: "r2", status: "idle", current_job: null },
          { resource: "r3", status: "down", current_job: null },
          { resource: "r4", status: "off_shift", current_job: null },
        ],
        jobs: [
          {
            job: "job-1",
            order: "o1",
            next_step: "s1",
            location: "b1",
            quantity: 1,
          },
        ],
      },
    };
    expect(isSimulationEvent(event)).toBe(true);
    expect(
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [event],
      }).events,
    ).toEqual([event]);
    expect(
      parseSimulationEventStream(JSON.stringify(event)),
    ).toEqual([event]);
  });

  it("accepts push-source snapshot jobs with empty order and next_step", () => {
    expect(
      isSimulationEvent({
        seq: 0,
        time: 1,
        type: "day_snapshot",
        payload: {
          buffers: [],
          resources: [],
          jobs: [
            {
              job: "job-1",
              order: "",
              next_step: "",
              location: "source/out",
              quantity: 1,
            },
          ],
        },
      }),
    ).toBe(true);
  });

  it("rejects malformed day_snapshot payloads", () => {
    const base = {
      buffers: [{ buffer: "b1", item: "plate", quantity: 3 }],
      resources: [{ resource: "r1", status: "idle", current_job: null }],
      jobs: [
        {
          job: "job-1",
          order: "o1",
          next_step: "s1",
          location: "b1",
          quantity: 1,
        },
      ],
    };
    const invalidPayloads: unknown[] = [
      // extra nested key in a buffer entry
      {
        ...base,
        buffers: [{ buffer: "b1", item: "plate", quantity: 3, extra: 1 }],
      },
      // extra key at payload level
      { ...base, extra: [] },
      // missing current_job
      { ...base, resources: [{ resource: "r1", status: "idle" }] },
      // unsupported status
      {
        ...base,
        resources: [{ resource: "r1", status: "working", current_job: null }],
      },
      // current_job wrong types
      {
        ...base,
        resources: [{ resource: "r1", status: "idle", current_job: 42 }],
      },
      {
        ...base,
        resources: [{ resource: "r1", status: "idle", current_job: "" }],
      },
      // current_job must match status: busy <-> string, otherwise null
      {
        ...base,
        resources: [{ resource: "r1", status: "busy", current_job: null }],
      },
      {
        ...base,
        resources: [
          { resource: "r1", status: "idle", current_job: "job-1" },
        ],
      },
      // negative / fractional quantities
      {
        ...base,
        buffers: [{ buffer: "b1", item: "plate", quantity: -1 }],
      },
      {
        ...base,
        jobs: [{ ...base.jobs[0], quantity: -2 }],
      },
      {
        ...base,
        buffers: [{ buffer: "b1", item: "plate", quantity: 1.5 }],
      },
      // missing jobs array
      { buffers: base.buffers, resources: base.resources },
      // buffers not an array
      { ...base, buffers: {} },
      { ...base, buffers: null },
      // job entry missing quantity
      {
        ...base,
        jobs: [{ job: "j1", order: "o1", next_step: "s1", location: "b1" }],
      },
      // empty buffer/item strings
      {
        ...base,
        buffers: [{ buffer: "", item: "plate", quantity: 3 }],
      },
      // extra nested key in a job entry
      {
        ...base,
        jobs: [{ ...base.jobs[0], extra: true }],
      },
    ];
    for (const payload of invalidPayloads) {
      expect(isSimulationEvent({ seq: 0, time: 1, type: "day_snapshot", payload })).toBe(false);
      expect(() =>
        parseSimulationRunResult({
          status: "completed",
          source: "simulator",
          events: [{ seq: 0, time: 1, type: "day_snapshot", payload }],
        }),
      ).toThrow("invalid response");
    }
  });
});

function runSummaryPayload(): Record<string, unknown> {
  return {
    kpis: {
      windowStart: 0,
      windowEnd: 10,
      products: [
        {
          product: "widget",
          completed: 4,
          throughputPerTick: 0.4,
          meanCycleTime: 2.5,
          p95CycleTime: 4,
        },
      ],
      resources: [
        {
          resource: "Cutter",
          utilization: 0.75,
          downtimeFraction: 0.05,
          jobsProcessed: 4,
        },
      ],
      buffers: [
        { buffer: "Cutter/in", meanLevel: 1.5, maxLevel: 3, meanWait: 0.25 },
      ],
      meanWip: 2,
      ordersCompleted: 4,
      ordersLate: 1,
      stockoutEvents: 2,
    },
    meta: {
      seed: 1,
      horizonDays: 10,
      warmupDays: 0,
      eventsProcessed: 42,
      modelHash: "0123456789abcdef",
      scenarioHash: "fedcba9876543210",
      libraryVersion: "1.0.0",
    },
  };
}

function summaryEvent(seq = 2, time = 10) {
  return {
    seq,
    time,
    type: "run_summary",
    payload: runSummaryPayload(),
  };
}

describe("run_summary contract", () => {
  it("accepts a valid trailing summary and exposes it on parsed results", () => {
    const event = summaryEvent();
    expect(isSimulationEvent(event)).toBe(true);

    const result = parseSimulationRunResult({
      status: "completed",
      source: "simulator",
      events: [event],
    });
    expect(result.summary).toEqual(runSummaryPayload());
    expect(result.events).toEqual([event]);

    const stream = parseSimulationEventStream(JSON.stringify(event));
    expect(stream).toEqual([event]);

    // The held Go validator also accepts empty KPI lists with zero totals.
    const empty = {
      ...event,
      payload: {
        kpis: {
          windowStart: 0,
          windowEnd: 5,
          products: [],
          resources: [],
          buffers: [],
          meanWip: 0,
          ordersCompleted: 0,
          ordersLate: 0,
          stockoutEvents: 0,
        },
        meta: {
          seed: 1,
          horizonDays: 5,
          warmupDays: 0,
          eventsProcessed: 0,
          modelHash: "0123456789abcdef",
          scenarioHash: "fedcba9876543210",
          libraryVersion: "1.0.0",
        },
      },
    };
    expect(isSimulationEvent(empty)).toBe(true);
  });

  it("keeps absent summaries valid (demo and pre-U8 backends)", () => {
    expect(
      parseSimulationRunResult({
        status: "completed",
        source: "demo",
        events: [],
      }),
    ).toEqual({ status: "completed", source: "demo", events: [] });
  });

  it("rejects extra nested keys and wrong types", () => {
    const base = runSummaryPayload() as {
      kpis: Record<string, unknown>;
      meta: Record<string, unknown>;
    };
    const invalidPayloads: unknown[] = [
      { ...base, kpis: { ...base.kpis, extra: 1 } },
      {
        ...base,
        kpis: { ...base.kpis, ordersCompleted: "4" },
      },
      {
        ...base,
        kpis: {
          ...base.kpis,
          resources: [
            {
              ...(base.kpis.resources as Array<Record<string, unknown>>)[0],
              utilization: 1.1,
            },
          ],
        },
      },
      { ...base, kpis: { ...base.kpis, meanWip: -0.1 } },
      { ...base, kpis: { ...base.kpis, windowStart: 9, windowEnd: 8 } },
      { ...base, meta: { ...base.meta, horizonDays: 0 } },
      { ...base, meta: { ...base.meta, modelHash: "0123456789ABCDEF" } },
      { ...base, meta: { ...base.meta, warmupDays: 10 } },
      { ...base, meta: { ...base.meta, extra: true } },
    ];
    for (const payload of invalidPayloads) {
      expect(isSimulationEvent({ seq: 0, time: 10, type: "run_summary", payload })).toBe(false);
    }
  });

  it("enforces at most one summary and that it is last", () => {
    const summary = summaryEvent(2, 10);
    const later = {
      seq: 3,
      time: 11,
      type: "order_cancelled",
      payload: { order: "order-1" },
    };

    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [summary, later],
      }),
    ).toThrow("run_summary must be the final simulation event");

    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        source: "simulator",
        events: [summary, summaryEvent(3, 10)],
      }),
    ).toThrow("only one run_summary");

    expect(() =>
      parseSimulationEventStream(
        [JSON.stringify(summary), JSON.stringify(later)].join("\n"),
      ),
    ).toThrow("run_summary must be the final simulation event");
  });
});
