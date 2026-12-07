import { describe, expect, it } from "vitest";
import {
  advancePlayback,
  createPlaybackState,
  getPlayedEvents,
  isSimulationEvent,
  parseSimulationEventStream,
  parseSimulationRunResult,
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

    expect(parseSimulationRunResult({ status: "completed", events: [first] }))
      .toEqual({ status: "completed", events: [first] });
    expect(parseSimulationRunResult({ status: "completed", events: [] }).events)
      .toEqual([]);
    expect(() =>
      parseSimulationRunResult({ status: "failed", events: [] }),
    ).toThrow("invalid response");
    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        events: [second, first],
      }),
    ).toThrow("ordered by sequence");
    expect(() =>
      parseSimulationRunResult({
        status: "completed",
        events: [
          { ...first, seq: 1, time: 20 },
          { ...second, seq: 2, time: 10 },
        ],
      }),
    ).toThrow("ordered by time");
  });

  it("advances playback by simulation time and stops at the last event", () => {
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
      {
        seq: 2,
        time: 30,
        type: "order_cancelled",
        payload: { order: "order-3" },
      },
    ] as const;
    let playback = createPlaybackState([...events]);
    expect(playback.currentTime).toBe(0);
    expect(playback.eventIndex).toBe(0);

    playback = setPlaybackSpeed(playback, 2);
    playback = setPlaybackPlaying(playback, true);
    playback = advancePlayback(playback, 1000);
    expect(playback.currentTime).toBe(20);
    expect(playback.eventIndex).toBe(2);
    expect(playback.isPlaying).toBe(true);

    playback = advancePlayback(playback, 1000);
    expect(playback.currentTime).toBe(30);
    expect(playback.eventIndex).toBe(3);
    expect(playback.isPlaying).toBe(false);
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
});
