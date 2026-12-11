import { describe, expect, it } from "vitest";
import type { SimulationEvent } from "@orbit/sim-view";
import { EVENT_TONE_CLASSES, formatEvent } from "../src/simulation/event-format";

describe("formatEvent", () => {
  it("formats order lifecycle events with late/quantity wording", () => {
    expect(
      formatEvent({
        seq: 0,
        time: 0,
        type: "order_released",
        payload: { order: "order-1", product: "widget", quantity: 3 },
      }),
    ).toEqual({
      title: "Order released",
      summary: "order-1: 3 × widget",
      tone: "info",
    });

    expect(
      formatEvent({
        seq: 1,
        time: 5,
        type: "order_completed",
        payload: { order: "order-1", quantity: 1, late: false },
      }).summary,
    ).toBe("order-1: 1 unit delivered");

    const late = formatEvent({
      seq: 2,
      time: 6,
      type: "order_completed",
      payload: { order: "order-1", quantity: 3, late: true },
    });
    expect(late.title).toBe("Order completed late");
    expect(late.tone).toBe("warn");

    expect(
      formatEvent({
        seq: 3,
        time: 7,
        type: "order_cancelled",
        payload: { order: "order-9" },
      }),
    ).toEqual({ title: "Order cancelled", summary: "order-9", tone: "bad" });
  });

  it("formats job movement with an arrow summary", () => {
    expect(
      formatEvent({
        seq: 0,
        time: 0,
        type: "job_created",
        payload: { job: "job-1", order: "order-1", quantity: 2 },
      }),
    ).toEqual({
      title: "Job created",
      summary: "job-1 for order-1 (2 units)",
      tone: "info",
    });
    expect(
      formatEvent({
        seq: 1,
        time: 1,
        type: "job_moved",
        payload: { job: "job-1", from: "Cutter", to: "Packer" },
      }),
    ).toEqual({
      title: "Job moved",
      summary: "job-1: Cutter → Packer",
      tone: "neutral",
    });
  });

  it("flags scrap in finished steps and keeps clean steps good", () => {
    const clean = formatEvent({
      seq: 0,
      time: 2,
      type: "step_finished",
      payload: {
        job: "job-1",
        step: "Process 1",
        resource: "Cutter",
        good: 3,
        scrap: 0,
      },
    });
    expect(clean.tone).toBe("good");
    expect(clean.summary).toContain("3 good, 0 scrap");

    const scrapped = formatEvent({
      seq: 1,
      time: 3,
      type: "step_finished",
      payload: {
        job: "job-1",
        step: "Process 1",
        resource: "Cutter",
        good: 2,
        scrap: 1,
      },
    });
    expect(scrapped.tone).toBe("warn");

    expect(
      formatEvent({
        seq: 2,
        time: 1,
        type: "step_started",
        payload: { job: "job-1", step: "Process 1", resource: "Cutter" },
      }).tone,
    ).toBe("info");
    expect(
      formatEvent({
        seq: 3,
        time: 4,
        type: "step_interrupted",
        payload: { id: "job-1", step: "Process 1", resource: "Cutter" },
      }).tone,
    ).toBe("warn");
  });

  it("formats resource health transitions", () => {
    const failed = formatEvent({
      seq: 0,
      time: 0,
      type: "resource_failed",
      payload: { resource: "Cutter" },
    });
    expect(failed).toEqual({
      title: "Resource failed",
      summary: "Cutter",
      tone: "bad",
    });
    expect(
      formatEvent({
        seq: 1,
        time: 1,
        type: "resource_repaired",
        payload: { resource: "Cutter" },
      }).tone,
    ).toBe("good");

    const offShift = formatEvent({
      seq: 2,
      time: 2,
      type: "resource_shift",
      payload: { resource: "Cutter", on_shift: false },
    });
    expect(offShift.title).toBe("Shift ended");
    expect(
      formatEvent({
        seq: 3,
        time: 3,
        type: "resource_shift",
        payload: { resource: "Cutter", on_shift: true },
      }).title,
    ).toBe("Shift started");
  });

  it("signs stock deltas and reports shortfalls", () => {
    const consumed = formatEvent({
      seq: 0,
      time: 0,
      type: "stock_changed",
      payload: { buffer: "raw", item: "ore", delta: -3, level: 7 },
    });
    expect(consumed.summary).toBe("raw: ore −3 → level 7");

    const restocked = formatEvent({
      seq: 1,
      time: 1,
      type: "stock_changed",
      payload: { buffer: "raw", item: "ore", delta: 5, level: 12 },
    });
    expect(restocked.summary).toContain("+5");

    expect(
      formatEvent({
        seq: 2,
        time: 2,
        type: "stock_out",
        payload: { buffer: "raw", item: "ore", shortfall: 2 },
      }),
    ).toEqual({
      title: "Stock out",
      summary: "raw: short 2 × ore",
      tone: "bad",
    });
  });

  it("formats day snapshots with buffer/resource/job counts", () => {
    expect(
      formatEvent({
        seq: 9,
        time: 12,
        type: "day_snapshot",
        payload: {
          buffers: [
            { buffer: "b1", item: "plate", quantity: 3 },
            { buffer: "b2", item: "bolt", quantity: 1 },
            { buffer: "b3", item: "plate", quantity: 0 },
          ],
          resources: [
            { resource: "r1", status: "busy", current_job: "job-1" },
            { resource: "r2", status: "idle", current_job: null },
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
      }),
    ).toEqual({
      title: "Day snapshot",
      summary: "Day 12 snapshot — 3 buffers, 2 resources, 1 job",
      tone: "neutral",
    });
    expect(
      formatEvent({
        seq: 10,
        time: 1,
        type: "day_snapshot",
        payload: { buffers: [], resources: [], jobs: [] },
      }).summary,
    ).toBe("Day 1 snapshot — 0 buffers, 0 resources, 0 jobs");
  });

  it("covers every event type with a tone class", () => {
    const types: SimulationEvent["type"][] = [
      "order_released",
      "order_completed",
      "order_cancelled",
      "job_created",
      "job_moved",
      "step_started",
      "step_finished",
      "step_interrupted",
      "resource_failed",
      "resource_repaired",
      "resource_shift",
      "stock_changed",
      "stock_out",
      "day_snapshot",
    ];
    expect(Object.keys(EVENT_TONE_CLASSES).sort()).toEqual(
      ["neutral", "info", "good", "warn", "bad"].sort(),
    );
    expect(types.length).toBe(14);
  });
});
