import { describe, expect, it } from "vitest";
import {
  createPlaybackState,
  type SimulationEvent,
} from "@orbit/sim-view";
import {
  formatSpeedLabel,
  getPlaybackDayBounds,
} from "../src/simulation/simulation-run-bar";

function event(time: number, type: SimulationEvent["type"], payload: unknown): SimulationEvent {
  return { seq: time, time, type, payload } as unknown as SimulationEvent;
}

describe("formatSpeedLabel", () => {
  it("labels playback speed in days per second", () => {
    expect(formatSpeedLabel(0.25)).toBe("0.25 day/s");
    expect(formatSpeedLabel(0.5)).toBe("0.5 day/s");
    expect(formatSpeedLabel(1)).toBe("1 day/s");
    expect(formatSpeedLabel(2)).toBe("2 day/s");
    expect(formatSpeedLabel(4)).toBe("4 day/s");
  });
});

describe("getPlaybackDayBounds", () => {
  it("uses the last snapshot day as the shared slider/label denominator", () => {
    const events = [
      event(0, "day_snapshot", { buffers: [], resources: [], jobs: [] }),
      event(4, "day_snapshot", { buffers: [], resources: [], jobs: [] }),
      event(5, "stock_out", { buffer: "b", item: "i", shortfall: 2 }),
    ];
    const bounds = getPlaybackDayBounds(createPlaybackState(events));
    expect(bounds).toEqual({ start: 0, end: 5, maxDay: 4 });
  });

  it("falls back to the last event time for snapshot-less (demo) streams", () => {
    const events = [
      event(0, "job_created", { job: "j", order: "o", quantity: 1 }),
      event(3, "stock_out", { buffer: "b", item: "i", shortfall: 2 }),
    ];
    const bounds = getPlaybackDayBounds(createPlaybackState(events));
    expect(bounds).toEqual({ start: 0, end: 3, maxDay: 3 });
  });
});
