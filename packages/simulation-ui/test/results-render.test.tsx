import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  createPlaybackState,
  deriveResults,
  type RunSummaryPayload,
  type SimulationEvent,
  type SimulationSchedule,
} from "@orbit/sim-view";
import { ResultsBoard } from "../src/simulation/orders-board";
import { ResultsStrip } from "../src/simulation/results-strip";
import {
  RunBudgetMeter,
  SimulationRunBar,
} from "../src/simulation/simulation-run-bar";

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

const schedule: SimulationSchedule = {
  horizonDays: 20,
  warmupDays: 0,
  orders: [
    { id: "order-a", item: "widget", quantity: 5, releaseDay: 0, dueDay: 3 },
    { id: "order-b", item: "widget", quantity: 2, releaseDay: 1, dueDay: 2 },
    { id: "order-c", item: "gadget", quantity: 1, releaseDay: 15, dueDay: 18 },
  ],
  calendars: [],
};

const events: SimulationEvent[] = [
  event(0, "order_released", {
    order: "order-a",
    product: "widget",
    quantity: 5,
  }),
  event(1, "order_released", {
    order: "order-b",
    product: "widget",
    quantity: 2,
  }),
  event(2, "job_created", {
    job: "push-job-1",
    order: "push-widget",
    quantity: 4,
  }),
  event(3, "step_finished", {
    job: "job-a",
    step: "step-1",
    resource: "Cutter",
    good: 8,
    scrap: 2,
  }),
  event(4, "stock_out", { buffer: "Cutter/in", item: "widget", shortfall: 3 }),
  event(5, "order_completed", {
    order: "order-a",
    quantity: 5,
    late: false,
  }),
  event(6, "order_completed", {
    order: "order-b",
    quantity: 2,
    late: true,
  }),
  event(10, "day_snapshot", {
    buffers: [],
    resources: [
      { resource: "Cutter", status: "busy", current_job: "job-a" },
    ],
    jobs: [
      {
        job: "job-a",
        order: "order-a",
        next_step: "step-1",
        location: "Cutter",
        quantity: 2,
      },
      {
        job: "job-b",
        order: "order-b",
        next_step: "step-1",
        location: "Cutter",
        quantity: 1,
      },
    ],
  }),
];

const results = deriveResults(events, schedule);

describe("ResultsStrip", () => {
  it("renders scoped headline tiles with the current-day WIP", () => {
    const html = renderToStaticMarkup(
      <ResultsStrip results={results} currentTime={10} />,
    );
    expect(html).toContain("Orders");
    expect(html).toContain("2 done · 1 late");
    expect(html).toContain("8 good units");
    expect(html).toContain("20.0%");
    expect(html).toContain("Stock-outs");
    expect(html).toContain("run total");
    expect(html).toContain("WIP");
    expect(html).toContain("today (day-end snapshot)");
    // Day-10 snapshot carries two jobs.
    expect(html).toContain(">2</span>");
  });

  it("shows an em dash instead of fabricated WIP for demo streams", () => {
    const demo = deriveResults(events.filter((item) => item.type !== "day_snapshot"));
    const html = renderToStaticMarkup(
      <ResultsStrip results={demo} currentTime={10} />,
    );
    expect(html).toContain("—");
    expect(html).toContain("No day snapshots in this run");
  });

  it("labels the warmup window when one is applied", () => {
    const warmed = deriveResults(events, schedule, { warmupDays: 10 });
    const html = renderToStaticMarkup(
      <ResultsStrip results={warmed} currentTime={10} />,
    );
    expect(html).toContain("Run totals exclude 10 warmup days.");
  });
});

describe("ResultsBoard", () => {
  it("renders the orders board, late badge, and degraded snapshot tables", () => {
    const html = renderToStaticMarkup(<ResultsBoard results={results} />);
    expect(html).toContain("Orders");
    expect(html).toContain("order-a");
    expect(html).toContain("order-b");
    expect(html).toContain("order-c");
    expect(html).toContain("Pending");
    expect(html).toContain("Completed late");
    expect(html).toContain("Late");
    expect(html).toContain("Fulfilled");
    expect(html).toContain("Push production");
    expect(html).toContain("4 × widget");
    expect(html).toContain("Scrap and yield");
    expect(html).toContain("Resource utilization");
    expect(html).toContain("day-end snapshot sampling");
    expect(html).toContain("Cutter");
    expect(html).toContain("Stock-outs");
    expect(html).toContain("Cutter/in · widget");
  });

  it("renders honest empty states for demo streams", () => {
    const demo = deriveResults(events.filter((item) => item.type !== "day_snapshot"));
    const html = renderToStaticMarkup(<ResultsBoard results={demo} />);
    expect(html).toContain("No day snapshots in this run");
    // Event-derived stock-outs still render without snapshots.
    expect(html).toContain("Cutter/in · widget");
  });
});

describe("SimulationRunBar results surface", () => {
  it("offers a Results dialog button when results are available", () => {
    const html = renderToStaticMarkup(
      <SimulationRunBar
        playback={createPlaybackState(events)}
        source="simulator"
        results={results}
        onPlaybackToggle={() => {}}
        onPlaybackSeek={() => {}}
        onPlaybackRestart={() => {}}
        onPlaybackSpeedChange={() => {}}
      />,
    );
    expect(html).toContain("Results");
    expect(html).toContain("aria-haspopup=\"dialog\"");
    // Dialogs stay closed until the user opens them.
    expect(html).not.toContain("Run results");
  });

  it("disables the Results button without results (demo-unavailable state)", () => {
    const html = renderToStaticMarkup(
      <SimulationRunBar
        playback={createPlaybackState(events)}
        results={null}
        onPlaybackToggle={() => {}}
        onPlaybackSeek={() => {}}
        onPlaybackRestart={() => {}}
        onPlaybackSpeedChange={() => {}}
      />,
    );
    expect(html).toContain("disabled");
  });
});

const backendSummary: RunSummaryPayload = {
  kpis: {
    windowStart: 0,
    windowEnd: 20,
    products: [
      {
        product: "widget",
        completed: 9,
        throughputPerTick: 0.45,
        meanCycleTime: 3.2,
        p95CycleTime: 6.4,
      },
    ],
    resources: [
      {
        resource: "Cutter",
        utilization: 0.8,
        downtimeFraction: 0.1,
        jobsProcessed: 9,
      },
    ],
    buffers: [
      { buffer: "Cutter/in", meanLevel: 2.5, maxLevel: 6, meanWait: 0.7 },
    ],
    meanWip: 4.2,
    ordersCompleted: 9,
    ordersLate: 3,
    stockoutEvents: 7,
  },
  meta: {
    seed: 7,
    horizonDays: 20,
    warmupDays: 0,
    eventsProcessed: 88,
    modelHash: "1111222233334444",
    scenarioHash: "aaaabbbbccccdddd",
    libraryVersion: "1.0.0",
  },
};

describe("backend summary preference in results surfaces", () => {
  it("shows backend headline KPIs and provenance in the overview strip", () => {
    const html = renderToStaticMarkup(
      <ResultsStrip
        results={results}
        currentTime={10}
        summary={backendSummary}
      />,
    );
    expect(html).toContain("9 done · 3 late");
    expect(html).toContain("backend-computed · run total");
    expect(html).toContain("7");
    expect(html).toContain("Mean WIP");
    expect(html).toContain("4.2");
    expect(html).toContain("Headline KPIs are backend-computed");
    // Derived per-day WIP still drives the "today" tile.
    expect(html).toContain("today (day-end snapshot)");
  });

  it("renders backend product, resource, buffer, and meta rows on the board", () => {
    const html = renderToStaticMarkup(
      <ResultsBoard results={results} summary={backendSummary} />,
    );
    expect(html).toContain("Backend-computed KPIs");
    expect(html).toContain("Throughput/tick");
    expect(html).toContain("0.45");
    expect(html).toContain("Utilization");
    expect(html).toContain("Downtime");
    expect(html).toContain("80.0%");
    expect(html).toContain("10.0%");
    expect(html).toContain("Buffer levels (whole window)");
    expect(html).toContain("Mean level");
    expect(html).toContain("2.5");
    expect(html).toContain("seed 7");
    expect(html).toContain("horizon 20d");
    expect(html).toContain("88 events");
    expect(html).toContain('title="1111222233334444"');
    expect(html).toContain("11112222");
  });

  it("keeps derived values when the summary is absent", () => {
    const html = renderToStaticMarkup(<ResultsBoard results={results} />);
    expect(html).not.toContain("Backend-computed KPIs");
    expect(html).toContain("2 completed");
  });
});

describe("RunBudgetMeter", () => {
  it("renders estimated vs budget with one decimal and the tone label", () => {
    const html = renderToStaticMarkup(
      <RunBudgetMeter
        estimate={{
          status: "ready",
          estimatedBytes: 4 * 1024 * 1024,
          budgetBytes: 16 * 1024 * 1024,
        }}
      />,
    );
    expect(html).toContain("4.0 MB / 16.0 MB");
    expect(html).toContain("25% of the 16 MiB");
    expect(html).toContain('role="meter"');
  });

  it("flags over-budget estimates and degrades failures non-blockingly", () => {
    const over = renderToStaticMarkup(
      <RunBudgetMeter
        estimate={{
          status: "ready",
          estimatedBytes: 17 * 1024 * 1024,
          budgetBytes: 16 * 1024 * 1024,
        }}
      />,
    );
    expect(over).toContain("over budget");
    expect(over).toContain("At or over the 16 MiB budget");

    const unavailable = renderToStaticMarkup(
      <RunBudgetMeter estimate={{ status: "unavailable" }} />,
    );
    expect(unavailable).toContain("estimate unavailable");
  });
});
