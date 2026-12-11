import { describe, expect, it } from "vitest";
import {
  buildDayIndex,
  getDayIndexBuildCount,
  getSnapshotAtDay,
  getStacksOverTime,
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

function freshEvents(): SimulationEvent[] {
  const day1 = snapshot({
    buffers: [{ buffer: "b1", item: "plate", quantity: 3 }],
  });
  const day5 = snapshot({
    buffers: [{ buffer: "b1", item: "plate", quantity: 10 }],
  });
  const day10 = snapshot({
    buffers: [{ buffer: "b1", item: "plate", quantity: 4 }],
  });
  return [
    snapshotEvent(0, 1, day1),
    snapshotEvent(1, 5, day5),
    snapshotEvent(2, 10, day10),
  ];
}

describe("day-index memoization", () => {
  it("builds the index once per events-array identity", () => {
    const events = freshEvents();
    const before = getDayIndexBuildCount();

    const first = buildDayIndex(events);
    const second = buildDayIndex(events);

    expect(second).toBe(first);
    expect(getDayIndexBuildCount()).toBe(before + 1);

    // Snapshot/stacks derivations over the same array reuse the index.
    expect(getSnapshotAtDay(events, 5)).toBe(
      (events[1] as { payload: DaySnapshotPayload }).payload,
    );
    getStacksOverTime(events);
    getSnapshotAtDay(events, 10);
    expect(getDayIndexBuildCount()).toBe(before + 1);
  });

  it("rebuilds for a different events-array identity with equal contents", () => {
    const events = freshEvents();
    const copy = [...events];
    const before = getDayIndexBuildCount();

    const fromCopy = buildDayIndex(copy);
    expect(getDayIndexBuildCount()).toBe(before + 1);
    expect(fromCopy.days).toEqual([1, 5, 10]);
    expect(fromCopy).not.toBe(buildDayIndex(events));
  });

  it("memoizes stacks over time per index identity", () => {
    const events = freshEvents();
    const index = buildDayIndex(events);

    const fromEvents = getStacksOverTime(events);
    expect(getStacksOverTime(events)).toBe(fromEvents);
    expect(getStacksOverTime(index)).toBe(fromEvents);
    expect(fromEvents.get("b1|plate")).toEqual([
      { day: 1, level: 3 },
      { day: 5, level: 10 },
      { day: 10, level: 4 },
    ]);
  });

  it("keeps seek purity: 10 -> 5 returns the exact day-5 snapshot", () => {
    const events = freshEvents();
    const day5Payload = (events[1] as { payload: DaySnapshotPayload })
      .payload;

    expect(getSnapshotAtDay(events, 10)).toBe(
      (events[2] as { payload: DaySnapshotPayload }).payload,
    );
    expect(getSnapshotAtDay(events, 5)).toBe(day5Payload);
    expect(getSnapshotAtDay(events, 5)).toBe(day5Payload);
  });
});
