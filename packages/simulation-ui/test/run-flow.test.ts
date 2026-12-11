import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPlaybackState,
  setPlaybackSpeed,
  type SimulationRunRequest,
} from "@orbit/sim-view";
import {
  activateDiagnosticBlock,
  createRunEstimateController,
  createRunFlowLifecycle,
  createRunFlowRunner,
  getEstimateUrl,
  mapRunHttpError,
  matchDiagnosticBlockId,
  normalizeRunDiagnostics,
  restartPlayback,
} from "../src/simulation/hooks/use-run-flow";

const verifyEndpoint = "http://api.test/api/v1/verify";
const runEndpoint = "http://api.test/api/v1/runs";

const runRequest: SimulationRunRequest = {
  schematic: {
    schemaVersion: "1.0",
    blocks: [],
    wires: [],
  } as unknown as SimulationRunRequest["schematic"],
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function runnerWith(fetchFn: typeof fetch) {
  return createRunFlowRunner({
    fetchFn,
    runEndpoint,
    verifyEndpoint,
    apiHint: "check the API",
  });
}

describe("normalizeRunDiagnostics", () => {
  it("shares one normalizer for today's string errors and future object errors", () => {
    expect(
      normalizeRunDiagnostics([
        "source 'feeder' has no outgoing connection",
        { message: "buffer 'raw' is unreachable", blockId: "raw-buffer" },
        { severity: "error", path: "/blocks/1", message: "bad delay" },
        {
          severity: "error",
          path: "/blocks/2",
          message: "invalid quantity",
          blockId: "cutter",
        },
        "   ",
        42,
      ]),
    ).toEqual([
      { message: "source 'feeder' has no outgoing connection" },
      { message: "buffer 'raw' is unreachable", blockId: "raw-buffer" },
      { message: "bad delay", severity: "error", path: "/blocks/1" },
      { message: "invalid quantity", severity: "error", path: "/blocks/2", blockId: "cutter" },
    ]);
  });

  it("returns an empty list for non-array payloads", () => {
    expect(normalizeRunDiagnostics(undefined)).toEqual([]);
    expect(normalizeRunDiagnostics("boom")).toEqual([]);
  });
});

describe("mapRunHttpError", () => {
  const context = { phase: "run" as const, endpoint: runEndpoint, apiHint: "check the API" };

  it("surfaces a 400 backend message verbatim", () => {
    const feedback = mapRunHttpError(
      400,
      { error: "Request must include a schematic." },
      context,
    );
    expect(feedback.status).toBe("error");
    expect(feedback.message).toBe("Request must include a schematic.");
    expect(feedback.guidance).toBeUndefined();
  });

  it("adds budget guidance to every 413 variant", () => {
    const estimated = mapRunHttpError(
      413,
      { error: "Estimated simulator output exceeds the 16 MB limit." },
      context,
    );
    expect(estimated.message).toBe(
      "Estimated simulator output exceeds the 16 MB limit.",
    );
    expect(estimated.guidance).toContain("16 MiB");
    expect(estimated.guidance).toContain("horizonDays");

    const produced = mapRunHttpError(
      413,
      { error: "Simulator output exceeds the 16 MB limit." },
      context,
    );
    expect(produced.guidance).toContain("horizonDays");

    const request = mapRunHttpError(
      413,
      { error: "Request body exceeds the 1 MB limit." },
      context,
    );
    expect(request.guidance).toContain("1 MiB");
    expect(request.guidance).toContain("Reduce");

    const unknown = mapRunHttpError(413, {}, context);
    expect(unknown.message).toContain("413");
    expect(unknown.guidance).toContain("16 MiB");
  });

  it("keeps the CORS hint on 403", () => {
    const feedback = mapRunHttpError(403, {}, context);
    expect(feedback.message).toContain("check the API");
    expect(feedback.message).toContain(runEndpoint);
  });

  it("parses run-422 string errors into a list", () => {
    const feedback = mapRunHttpError(
      422,
      {
        valid: false,
        errors: [
          "source 'feeder' has no outgoing connection",
          "sink 'dock' has no incoming connection",
        ],
      },
      context,
    );
    expect(feedback.status).toBe("error");
    expect(feedback.errors).toEqual([
      { message: "source 'feeder' has no outgoing connection" },
      { message: "sink 'dock' has no incoming connection" },
    ]);
    expect(feedback.message).toBe("Run failed verification.");
  });

  it("tolerates future object-shaped 422 errors", () => {
    const feedback = mapRunHttpError(
      422,
      {
        valid: false,
        errors: [
          { severity: "error", path: "/blocks/0", message: "bad", blockId: "feeder" },
        ],
      },
      context,
    );
    expect(feedback.errors).toEqual([
      {
        message: "bad",
        severity: "error",
        path: "/blocks/0",
        blockId: "feeder",
      },
    ]);
  });

  it("gives download-free copy for 503 (API reachable, CLI missing)", () => {
    const feedback = mapRunHttpError(503, {}, context);
    expect(feedback.message).toContain("reachable");
    expect(feedback.message).toContain("simulator CLI is not configured");
    expect(feedback.message).not.toContain("cannot reach");
  });

  it("keeps the full, untruncated 500 simulator text", () => {
    const stderr = [
      "terminate called after throwing an instance of 'std::runtime_error'",
      "  what():  buffer capacity overflow at block 'cutter'",
      "x".repeat(600),
    ].join("\n");
    const feedback = mapRunHttpError(500, { error: stderr }, context);
    expect(feedback.details).toBe(stderr);
    expect(feedback.details).toContain("x".repeat(600));
  });
});

describe("createRunFlowRunner", () => {
  function recordingFetch() {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === verifyEndpoint) {
        return jsonResponse({ valid: true, message: "ok" });
      }
      return jsonResponse({ status: "completed", source: "simulator", events: [] });
    });
    return fetchFn as unknown as typeof fetch & {
      mock: { calls: unknown[][] };
    };
  }

  it("verifies then runs and returns the parsed result", async () => {
    const fetchFn = recordingFetch();
    const outcome = await runnerWith(fetchFn).run(runRequest);

    expect(outcome.status).toBe("success");
    if (outcome.status === "success") {
      expect(outcome.result.source).toBe("simulator");
      expect(outcome.result.events).toEqual([]);
      expect(outcome.cached).toBe(false);
    }
    expect(fetchFn.mock.calls).toHaveLength(2);
    expect(String(fetchFn.mock.calls[0][0])).toBe(verifyEndpoint);
    expect(String(fetchFn.mock.calls[1][0])).toBe(runEndpoint);
  });

  it("reuses a cached result for an identical request without fetching", async () => {
    const fetchFn = recordingFetch();
    const runner = runnerWith(fetchFn);
    await runner.run(runRequest);
    const cached = await runner.run(runRequest);

    expect(cached.status).toBe("success");
    if (cached.status === "success") {
      expect(cached.cached).toBe(true);
    }
    expect(fetchFn.mock.calls).toHaveLength(2);
  });

  it("re-runs when the design changes or when the cache is bypassed", async () => {
    const fetchFn = recordingFetch();
    const runner = runnerWith(fetchFn);
    await runner.run(runRequest);
    const changedRequest = {
      ...runRequest,
      schematic: {
        ...runRequest.schematic,
        wires: [{ id: "w1" }],
      },
    } as SimulationRunRequest;
    await runner.run(changedRequest);
    expect(fetchFn.mock.calls).toHaveLength(4);

    await runner.run(changedRequest, { bypassCache: true });
    expect(fetchFn.mock.calls).toHaveLength(6);
  });

  it("maps a 413 run response into budget guidance", async () => {
    const fetchFn = vi.fn(async (input: RequestInfo | URL) =>
      String(input) === verifyEndpoint
        ? jsonResponse({ valid: true })
        : jsonResponse(
            { error: "Estimated simulator output exceeds the 16 MB limit." },
            413,
          ),
    ) as unknown as typeof fetch;
    const outcome = await runnerWith(fetchFn).run(runRequest);
    expect(outcome.status).toBe("error");
    if (outcome.status === "error") {
      expect(outcome.feedback.message).toContain("Estimated simulator output");
      expect(outcome.feedback.guidance).toContain("horizonDays");
    }
  });

  it("keeps the API hint when the network is unreachable", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const outcome = await runnerWith(fetchFn).run(runRequest);
    expect(outcome.status).toBe("error");
    if (outcome.status === "error") {
      expect(outcome.feedback.message).toContain("cannot reach the Go API");
      expect(outcome.feedback.message).toContain("check the API");
    }
  });

  it("returns cancelled, not an error, when the request is aborted", async () => {
    const fetchFn = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    ) as unknown as typeof fetch;
    const lifecycle = createRunFlowLifecycle();
    const runner = runnerWith(fetchFn);

    const pending = runner.run(runRequest, { signal: lifecycle.begin() });
    lifecycle.cancel();
    const outcome = await pending;

    expect(outcome.status).toBe("cancelled");
    if (outcome.status === "cancelled") {
      expect(outcome.feedback.status).toBe("cancelled");
      expect(outcome.feedback.message).toContain("cancelled");
    }
  });

  it("passes an abort signal to both fetches", async () => {
    const fetchFn = recordingFetch();
    const controller = new AbortController();
    await runnerWith(fetchFn).run(runRequest, { signal: controller.signal });
    for (const call of fetchFn.mock.calls) {
      expect(call[1]).toMatchObject({ signal: controller.signal });
    }
  });
});

describe("createRunFlowLifecycle", () => {
  it("aborts the in-flight signal on cancel and on dispose (unmount)", () => {
    const lifecycle = createRunFlowLifecycle();
    const cancelled = lifecycle.begin();
    expect(cancelled.aborted).toBe(false);
    lifecycle.cancel();
    expect(cancelled.aborted).toBe(true);

    const unmounted = lifecycle.begin();
    lifecycle.dispose();
    expect(unmounted.aborted).toBe(true);
  });
});

describe("matchDiagnosticBlockId", () => {
  const blocks = [
    {
      id: "feeder",
      column: 0,
      row: 0,
      config: { name: "Metal source", enabled: true, capacityPerMinute: 60, parts: [] },
    },
    {
      id: "cutter",
      column: 1,
      row: 0,
      config: { name: "Cutter", enabled: true, capacityPerMinute: 60, parts: [] },
    },
  ];

  it("links an entry whose text uniquely names a block", () => {
    expect(
      matchDiagnosticBlockId({ message: "source 'Metal source' has no wire" }, blocks),
    ).toBe("feeder");
    expect(
      matchDiagnosticBlockId({ message: "block cutter is unreachable" }, blocks),
    ).toBe("cutter");
  });

  it("prefers a future structured blockId", () => {
    expect(
      matchDiagnosticBlockId({ message: "unrelated", blockId: "cutter" }, blocks),
    ).toBe("cutter");
  });

  it("does not link ambiguous or unknown text", () => {
    expect(
      matchDiagnosticBlockId(
        { message: "Metal source and Cutter disagree" },
        blocks,
      ),
    ).toBeNull();
    expect(matchDiagnosticBlockId({ message: "nowhere" }, blocks)).toBeNull();
  });
});

describe("restartPlayback", () => {
  it("seeks to the start and resumes playing", () => {
    const events = [
      {
        seq: 0,
        time: 4,
        type: "day_snapshot" as const,
        payload: { buffers: [], resources: [], jobs: [] },
      },
    ];
    const playback = setPlaybackSpeed(createPlaybackState(events), 2);
    const restarted = restartPlayback(playback);
    expect(restarted.currentTime).toBe(0);
    expect(restarted.isPlaying).toBe(true);
    expect(restarted.speed).toBe(2);
  });
});

describe("getEstimateUrl", () => {
  it("derives the sibling estimate path from absolute and relative run endpoints", () => {
    expect(getEstimateUrl("http://api.test/api/v1/runs")).toBe(
      "http://api.test/api/v1/runs/estimate",
    );
    expect(getEstimateUrl("http://api.test/api/v1/runs/")).toBe(
      "http://api.test/api/v1/runs/estimate",
    );
    expect(getEstimateUrl("http://api.test/api/v1/runs?debug=1")).toBe(
      "http://api.test/api/v1/runs/estimate",
    );
    expect(getEstimateUrl("/api/v1/runs")).toBe("/api/v1/runs/estimate");
    expect(getEstimateUrl("   ")).toBeUndefined();
  });
});

describe("activateDiagnosticBlock", () => {
  const blocks = [
    {
      id: "feeder",
      column: 0,
      row: 0,
      config: { name: "Metal source", enabled: true, capacityPerMinute: 60, parts: [] },
    },
    {
      id: "cutter",
      column: 1,
      row: 0,
      config: { name: "Cutter", enabled: true, capacityPerMinute: 60, parts: [] },
    },
  ];

  it("selects the structured blockId target first", () => {
    const onSelectBlock = vi.fn();
    expect(
      activateDiagnosticBlock(
        { message: "invalid quantity", blockId: "cutter" },
        blocks,
        onSelectBlock,
      ),
    ).toBe(true);
    expect(onSelectBlock).toHaveBeenCalledWith("cutter");
  });

  it("falls back to the U7 unique name match and reports misses", () => {
    const onSelectBlock = vi.fn();
    expect(
      activateDiagnosticBlock(
        { message: "Metal source has no outgoing wire" },
        blocks,
        onSelectBlock,
      ),
    ).toBe(true);
    expect(onSelectBlock).toHaveBeenCalledWith("feeder");

    expect(
      activateDiagnosticBlock({ message: "nowhere" }, blocks, onSelectBlock),
    ).toBe(false);
    expect(onSelectBlock).toHaveBeenCalledTimes(1);
  });
});

describe("createRunEstimateController", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const readyBody = {
    estimatedBytes: 4 * 1024 * 1024,
    budgetBytes: 16 * 1024 * 1024,
  };

  function estimateFetch(
    handler: (init?: RequestInit) => Promise<Response> = async () =>
      jsonResponse(readyBody),
  ) {
    return vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) => handler(init),
    ) as unknown as typeof fetch & { mock: { calls: unknown[][] } };
  }

  it("debounces model changes into one estimate request", async () => {
    vi.useFakeTimers();
    const fetchFn = estimateFetch();
    const controller = createRunEstimateController({
      fetchFn,
      runEndpoint: "/api/v1/runs",
      debounceMs: 100,
    });

    controller.schedule(runRequest);
    await vi.advanceTimersByTimeAsync(50);
    controller.schedule(runRequest);
    await vi.advanceTimersByTimeAsync(99);
    expect(fetchFn.mock.calls).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(fetchFn.mock.calls).toHaveLength(1);
    expect(String(fetchFn.mock.calls[0][0])).toBe("/api/v1/runs/estimate");
    expect(controller.getState()).toEqual({ status: "ready", ...readyBody });
  });

  it("issues no estimate after unmount and aborts a newer call's request", async () => {
    vi.useFakeTimers();
    const fetchFn = estimateFetch();
    const unmounted = createRunEstimateController({
      fetchFn,
      runEndpoint: "/api/v1/runs",
      debounceMs: 100,
    });
    unmounted.schedule(runRequest);
    unmounted.dispose();
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchFn.mock.calls).toHaveLength(0);

    const signals: AbortSignal[] = [];
    const hangingFetch = estimateFetch(
      (init) =>
        new Promise<Response>(() => {
          if (init?.signal) {
            signals.push(init.signal);
          }
        }),
    );
    const controller = createRunEstimateController({
      fetchFn: hangingFetch,
      runEndpoint: "/api/v1/runs",
    });
    controller.refresh(runRequest);
    expect(controller.getState()).toEqual({ status: "loading" });
    controller.refresh(runRequest);
    expect(signals).toHaveLength(2);
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    controller.dispose();
    expect(signals[1].aborted).toBe(true);
  });

  it("degrades to unavailable without blocking when the endpoint fails", async () => {
    vi.useFakeTimers();
    const fetchFn = estimateFetch(async () => jsonResponse({ error: "nope" }, 404));
    const states: string[] = [];
    const controller = createRunEstimateController({
      fetchFn,
      runEndpoint: "/api/v1/runs",
      onState: (state) => states.push(state.status),
    });
    controller.refresh(runRequest);
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.getState()).toEqual({ status: "unavailable" });
    expect(states).toEqual(["loading", "unavailable"]);
  });
});
