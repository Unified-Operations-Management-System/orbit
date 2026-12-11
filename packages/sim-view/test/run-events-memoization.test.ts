import { describe, expect, it } from "vitest";
import {
  createPlaybackState,
  getPlayedEvents,
  parseSimulationRunResult,
  seekPlayback,
  type SimulationEvent,
} from "../src/run-events";

function cancelled(seq: number, time: number): SimulationEvent {
  return {
    seq,
    time,
    type: "order_cancelled",
    payload: { order: `order-${seq}` },
  };
}

describe("getPlayedEvents memoization", () => {
  it("reuses the slice for the same (events, eventIndex) across state objects", () => {
    const playback = createPlaybackState([
      cancelled(0, 1),
      cancelled(1, 2),
      cancelled(2, 3),
    ]);
    const at2 = seekPlayback(playback, 2);

    const first = getPlayedEvents(at2);
    // A new playback state object over the same events array and index
    // (as produced on every playback tick) hits the memo.
    expect(getPlayedEvents(seekPlayback(playback, 2))).toBe(first);
    expect(first.map((event) => event.seq)).toEqual([0, 1]);

    const at3 = seekPlayback(playback, 3);
    const next = getPlayedEvents(at3);
    expect(next).not.toBe(first);
    expect(next.map((event) => event.seq)).toEqual([0, 1, 2]);
  });

  it("re-slices when seeking back to an earlier index", () => {
    const playback = createPlaybackState([
      cancelled(0, 1),
      cancelled(1, 2),
      cancelled(2, 3),
    ]);
    const atEnd = getPlayedEvents(seekPlayback(playback, 3));
    const back = getPlayedEvents(seekPlayback(playback, 1));

    expect(back).not.toBe(atEnd);
    expect(back.map((event) => event.seq)).toEqual([0]);
    expect(getPlayedEvents(seekPlayback(playback, 1))).toBe(back);
  });
});

describe("defensive copies are retained", () => {
  it("createPlaybackState copies the caller's events array", () => {
    const source = [cancelled(0, 1), cancelled(1, 2)];
    const playback = createPlaybackState(source);

    source.push(cancelled(2, 3));

    expect(playback.events).toHaveLength(2);
  });

  it("parseSimulationRunResult copies the validated events array", () => {
    const events = [cancelled(0, 1)];
    const result = parseSimulationRunResult({
      status: "completed",
      source: "demo",
      events,
    });

    events.push(cancelled(1, 2));

    expect(result.events).toHaveLength(1);
    expect(result.events).not.toBe(events);
  });
});
