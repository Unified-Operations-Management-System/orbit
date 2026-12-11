import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import {
  createPlaybackState,
  createRunRequest,
  getPlaybackStartTime,
  parseSimulationRunResult,
  seekPlayback,
  setPlaybackPlaying,
  setPlaybackSpeed,
  SimulationState,
  type RunSummaryPayload,
  type SimulationBlock,
  type SimulationModel,
  type SimulationPlaybackState,
  type SimulationRunRequest,
  type SimulationRunResult,
  type SimulationRunSource,
} from "@orbit/sim-view";
import type { RunFeedback } from "../simulation-mode-control";
import { getHealthUrl, withApiHint } from "./api-hint";
import type { EditorSettings } from "./use-editor-storage";

export interface UseRunFlowOptions {
  fetchFn: typeof fetch;
  runEndpoint: string;
  verifyEndpoint: string;
  apiHint?: string;
  /** Reactive model identity; drives the debounced output-size estimate. */
  model: SimulationModel;
  modelRef: { current: SimulationModel };
  settings: EditorSettings;
  scheduleErrorFor: (model: SimulationModel) => string | null;
  setState: Dispatch<SetStateAction<SimulationState>>;
  setPendingSourceId: Dispatch<SetStateAction<string | null>>;
  setMovingBlockId: Dispatch<SetStateAction<string | null>>;
  setLoadingMessage: Dispatch<SetStateAction<string | null>>;
  setSaveMessage: Dispatch<SetStateAction<string>>;
}

export type RunDiagnosticSeverity = "error" | "warning" | "info";

/**
 * One verification error after normalizing today's strings and U9's
 * structured objects `{severity,path,message,blockId?}` (mirrors the
 * held `simdomain.Diagnostic` at commit 8833339). Legacy string entries
 * carry only `message`, so rendering must tolerate missing metadata.
 */
export interface RunDiagnostic {
  message: string;
  severity?: RunDiagnosticSeverity;
  path?: string;
  blockId?: string;
}

export type RunErrorPhase = "verify" | "run";

export interface RunErrorContext {
  phase: RunErrorPhase;
  endpoint: string;
  apiHint?: string;
}

export type RunFlowOutcome =
  | { status: "success"; result: SimulationRunResult; cached: boolean }
  | { status: "error"; feedback: RunFeedback }
  | { status: "cancelled"; feedback: RunFeedback };

export interface RunFlowRunner {
  run(
    request: SimulationRunRequest,
    options?: { signal?: AbortSignal; bypassCache?: boolean },
  ): Promise<RunFlowOutcome>;
  clearCache(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

/**
 * U7/R18: normalize verify/run `errors[]` defensively. Today the Go API
 * returns strings; U8/U9 will return `{severity,path,message,blockId?}`
 * objects. Both shapes become `{message, blockId?}` entries here, so the
 * UI never needs to know which contract is on the wire.
 */
export function normalizeRunDiagnostics(value: unknown): RunDiagnostic[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const diagnostics: RunDiagnostic[] = [];
  for (const entry of value) {
    if (typeof entry === "string") {
      if (entry.trim() !== "") {
        diagnostics.push({ message: entry });
      }
      continue;
    }
    if (isRecord(entry) && typeof entry.message === "string" && entry.message.trim() !== "") {
      diagnostics.push({
        message: entry.message,
        ...(entry.severity === "error" ||
        entry.severity === "warning" ||
        entry.severity === "info"
          ? { severity: entry.severity }
          : {}),
        ...(typeof entry.path === "string" && entry.path !== ""
          ? { path: entry.path }
          : {}),
        ...(typeof entry.blockId === "string" && entry.blockId !== ""
          ? { blockId: entry.blockId }
          : {}),
      });
    }
  }
  return diagnostics;
}

function apiErrorMessage(body: unknown): string | undefined {
  return isRecord(body) && typeof body.error === "string" && body.error !== ""
    ? body.error
    : undefined;
}

const OUTPUT_BUDGET_GUIDANCE =
  "The simulator output budget is 16 MiB. Reduce horizonDays or per-order quantities, then run again.";

/**
 * Status-aware error table (U7/R18). Single source of truth for how every
 * verify/run HTTP status becomes feedback; the hook only renders what this
 * returns.
 */
export function mapRunHttpError(
  status: number,
  body: unknown,
  context: RunErrorContext,
): RunFeedback {
  const backendMessage = apiErrorMessage(body);
  const phaseLabel = context.phase === "verify" ? "Design verification" : "Run";

  switch (status) {
    case 400:
      return {
        status: "error",
        message:
          backendMessage ??
          `${phaseLabel} request was rejected with status 400.`,
      };
    case 401:
      return { status: "error", message: `${phaseLabel} is not authorized.` };
    case 403:
      return {
        status: "error",
        message: withApiHint(
          context.endpoint,
          backendMessage ?? `${phaseLabel} was blocked by CORS (status 403).`,
          context.apiHint,
        ),
      };
    case 413: {
      const message =
        backendMessage ?? `${phaseLabel} failed with status 413 (output too large).`;
      const guidance = message.startsWith("Request body")
        ? "The request body is over the 1 MiB API limit. Reduce orders, calendars, or quantities, then run again."
        : message.startsWith("Estimated")
          ? "The pre-flight estimate is over the 16 MiB output budget. Reduce horizonDays or per-order quantities."
          : message.startsWith("Simulator output")
            ? "The simulator produced more than the 16 MiB output budget. Reduce horizonDays or per-order quantities."
            : OUTPUT_BUDGET_GUIDANCE;
      return { status: "error", message, guidance };
    }
    case 422: {
      const errors = normalizeRunDiagnostics(
        isRecord(body) ? body.errors : undefined,
      );
      if (errors.length === 0 && backendMessage) {
        errors.push({ message: backendMessage });
      }
      return {
        status: "error",
        message:
          errors.length > 0
            ? `${phaseLabel === "Design verification" ? "Design" : "Run"} failed verification.`
            : `${phaseLabel} failed with status 422.`,
        ...(errors.length > 0 ? { errors } : {}),
      };
    }
    case 503:
      return {
        status: "error",
        message:
          "The Go API is reachable but the simulator CLI is not configured (FACTORY_SIMULATOR_CLI).",
      };
    case 500:
      return {
        status: "error",
        message: `${phaseLabel} failed inside the simulator (status 500).`,
        ...(backendMessage ? { details: backendMessage } : {}),
      };
    default:
      return {
        status: "error",
        message:
          backendMessage ??
          `${phaseLabel} failed with status ${status}.`,
      };
  }
}

function networkFailureFeedback(context: RunErrorContext): RunFeedback {
  return {
    status: "error",
    message: withApiHint(
      context.endpoint,
      context.phase === "verify"
        ? "Design verification failed: cannot reach the Go API"
        : "Run request failed: cannot reach the Go API",
      context.apiHint,
    ),
  };
}

function cancelledFeedback(): RunFeedback {
  return { status: "cancelled", message: "Run cancelled." };
}

async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Derive the sibling estimate endpoint from the configured run endpoint.
 * Absolute (`http://host/api/v1/runs`) and relative (`/api/v1/runs`)
 * endpoints both work by string surgery, so the default relative editor
 * endpoint keeps functioning without a URL base. Query/hash suffixes are
 * dropped and the sibling `/estimate` path is appended.
 */
export function getEstimateUrl(runEndpoint: string): string | undefined {
  const trimmed = runEndpoint.trim();
  if (trimmed === "") {
    return undefined;
  }
  const [path] = trimmed.split(/[?#]/, 1);
  const base = path.endsWith("/") ? path.slice(0, -1) : path;
  if (base === "") {
    return undefined;
  }
  return `${base}/estimate`;
}

export type RunEstimateState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; estimatedBytes: number; budgetBytes: number }
  | { status: "unavailable" };

export interface RunEstimateController {
  /** Debounced request for model/schedule edits. */
  schedule(request: SimulationRunRequest): void;
  /** Immediate request, used before starting a run. */
  refresh(request: SimulationRunRequest): void;
  /** Cancel the pending debounce and any in-flight request. */
  cancel(): void;
  /** Cleanup for unmount: stop pending work until (if ever) reactivated. */
  dispose(): void;
  /**
   * Re-enable a controller after a dev-only StrictMode effect replay
   * (`setup → cleanup → setup`) invokes `dispose` without a real unmount.
   */
  activate(): void;
  getState(): RunEstimateState;
}

/**
 * Transport-free estimate client for the budget meter (U9). The Go
 * `/api/v1/runs/estimate` endpoint is purely additive: failures (old
 * backend without the route, network errors) degrade to `unavailable`
 * and never block a run. Newer calls and unmount abort the previous
 * request via AbortController.
 */
export function createRunEstimateController(options: {
  fetchFn: typeof fetch;
  runEndpoint: string;
  debounceMs?: number;
  onState?: (state: RunEstimateState) => void;
}): RunEstimateController {
  const { fetchFn, runEndpoint, debounceMs = 400, onState } = options;
  const estimateUrl = getEstimateUrl(runEndpoint);
  let state: RunEstimateState = { status: "idle" };
  let timer: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;
  let disposed = false;

  function emit(next: RunEstimateState) {
    state = next;
    onState?.(next);
  }

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function abort() {
    if (controller) {
      controller.abort();
      controller = null;
    }
  }

  async function fetchEstimate(request: SimulationRunRequest) {
    if (disposed) {
      return;
    }
    abort();
    if (!estimateUrl) {
      emit({ status: "unavailable" });
      return;
    }
    const active = new AbortController();
    controller = active;
    emit({ status: "loading" });
    try {
      const response = await fetchFn(estimateUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
        signal: active.signal,
      });
      const body = await readJsonBody(response);
      if (active.signal.aborted) {
        return;
      }
      if (
        response.ok &&
        isRecord(body) &&
        typeof body.estimatedBytes === "number" &&
        Number.isSafeInteger(body.estimatedBytes) &&
        body.estimatedBytes >= 0 &&
        typeof body.budgetBytes === "number" &&
        Number.isSafeInteger(body.budgetBytes) &&
        body.budgetBytes > 0
      ) {
        emit({
          status: "ready",
          estimatedBytes: body.estimatedBytes,
          budgetBytes: body.budgetBytes,
        });
      } else {
        emit({ status: "unavailable" });
      }
    } catch {
      if (!active.signal.aborted) {
        emit({ status: "unavailable" });
      }
    } finally {
      if (controller === active) {
        controller = null;
      }
    }
  }

  return {
    schedule(request) {
      if (disposed) {
        return;
      }
      clearTimer();
      abort();
      timer = setTimeout(() => {
        timer = null;
        void fetchEstimate(request);
      }, debounceMs);
    },
    refresh(request) {
      if (disposed) {
        return;
      }
      clearTimer();
      void fetchEstimate(request);
    },
    cancel() {
      clearTimer();
      abort();
    },
    activate() {
      disposed = false;
    },
    dispose() {
      disposed = true;
      clearTimer();
      abort();
    },
    getState() {
      return state;
    },
  };
}

/**
 * Transport-free verify-then-run controller with the in-memory replay
 * cache. Extracted from the hook so the status mapping, caching, and
 * AbortSignal behavior can be tested without a DOM.
 */
export function createRunFlowRunner(options: {
  fetchFn: typeof fetch;
  runEndpoint: string;
  verifyEndpoint: string;
  apiHint?: string;
}): RunFlowRunner {
  const { fetchFn, runEndpoint, verifyEndpoint, apiHint } = options;
  let cached: { key: string; result: SimulationRunResult } | null = null;

  function cancelledOrNetwork(
    error: unknown,
    signal: AbortSignal | undefined,
    context: RunErrorContext,
  ): RunFlowOutcome {
    if (signal?.aborted || isAbortError(error)) {
      return { status: "cancelled", feedback: cancelledFeedback() };
    }
    return { status: "error", feedback: networkFailureFeedback(context) };
  }

  return {
    clearCache() {
      cached = null;
    },
    async run(request, runOptions = {}) {
      const { signal, bypassCache = false } = runOptions;
      // createRunRequest builds keys in a fixed order, so identical
      // design+schedule input has an identical string.
      const key = JSON.stringify(request);
      if (!bypassCache && cached?.key === key) {
        return { status: "success", result: cached.result, cached: true };
      }
      if (signal?.aborted) {
        return { status: "cancelled", feedback: cancelledFeedback() };
      }

      const verifyContext: RunErrorContext = {
        phase: "verify",
        endpoint: verifyEndpoint,
        apiHint,
      };
      let verifyResponse: Response;
      try {
        // Verify stays schematic-only; the scenario is a run-envelope field.
        verifyResponse = await fetchFn(verifyEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schematic: request.schematic }),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        return cancelledOrNetwork(error, signal, verifyContext);
      }
      if (signal?.aborted) {
        return { status: "cancelled", feedback: cancelledFeedback() };
      }
      if (!verifyResponse.ok) {
        return {
          status: "error",
          feedback: mapRunHttpError(
            verifyResponse.status,
            await readJsonBody(verifyResponse),
            verifyContext,
          ),
        };
      }

      const runContext: RunErrorContext = {
        phase: "run",
        endpoint: runEndpoint,
        apiHint,
      };
      let runResponse: Response;
      try {
        runResponse = await fetchFn(runEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
          ...(signal ? { signal } : {}),
        });
      } catch (error) {
        return cancelledOrNetwork(error, signal, runContext);
      }
      const body = await readJsonBody(runResponse);
      if (signal?.aborted) {
        return { status: "cancelled", feedback: cancelledFeedback() };
      }
      if (!runResponse.ok) {
        return {
          status: "error",
          feedback: mapRunHttpError(runResponse.status, body, runContext),
        };
      }

      let result: SimulationRunResult;
      try {
        result = parseSimulationRunResult(body);
      } catch (error) {
        return {
          status: "error",
          feedback: {
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "Run endpoint returned an invalid response.",
          },
        };
      }
      cached = { key, result };
      return { status: "success", result, cached: false };
    },
  };
}

/**
 * Owns the abortable lifetime of a run. `cancel` is the Cancel button;
 * `dispose` is the unmount cleanup. Both abort the signal passed to fetch.
 */
export interface RunFlowLifecycle {
  begin(): AbortSignal;
  cancel(): void;
  dispose(): void;
}

export function createRunFlowLifecycle(): RunFlowLifecycle {
  let controller: AbortController | null = null;
  const abort = () => {
    if (controller) {
      controller.abort();
      controller = null;
    }
  };
  return {
    begin() {
      abort();
      controller = new AbortController();
      return controller.signal;
    },
    cancel: abort,
    dispose: abort,
  };
}

/**
 * R12 transport expectation: Restart seeks to the first day and resumes
 * playback (it is a replay action, not a pause).
 */
export function restartPlayback(
  state: SimulationPlaybackState,
): SimulationPlaybackState {
  return setPlaybackPlaying(
    seekPlayback(state, getPlaybackStartTime(state)),
    true,
  );
}

/**
 * Best-effort interim block linking until U9's structured diagnostics
 * carry an authoritative blockId: link only when an entry text names
 * exactly one block by id or display name.
 */
export function matchDiagnosticBlockId(
  diagnostic: RunDiagnostic,
  blocks: readonly SimulationBlock[],
): string | null {
  if (diagnostic.blockId && blocks.some((block) => block.id === diagnostic.blockId)) {
    return diagnostic.blockId;
  }
  const matches = blocks.filter(
    (block) =>
      diagnostic.message.includes(block.id) ||
      (block.config.name !== "" && diagnostic.message.includes(block.config.name)),
  );
  return matches.length === 1 ? matches[0].id : null;
}

/**
 * Diagnostic click path (U9): resolve the target block (structured
 * `blockId` first, U7 name match second) and hand it to the caller's
 * selection handler. Returns false when no unambiguous block matches.
 * The editor's handler selects the block and leaves the current mode
 * unchanged, so the inspector shows it without leaving Run.
 */
export function activateDiagnosticBlock(
  diagnostic: RunDiagnostic,
  blocks: readonly SimulationBlock[],
  onSelectBlock: (blockId: string) => void,
): boolean {
  const blockId = matchDiagnosticBlockId(diagnostic, blocks);
  if (!blockId) {
    return false;
  }
  onSelectBlock(blockId);
  return true;
}

/**
 * Health check and the verify-then-run orchestration (including the
 * preflight schedule check), extracted mechanically from the editor
 * component. Owns playback, run source, and run feedback state; the
 * editor keeps mode/selection state and passes its setters in.
 */
export function useRunFlow({
  fetchFn,
  runEndpoint,
  verifyEndpoint,
  apiHint,
  model,
  modelRef,
  settings,
  scheduleErrorFor,
  setState: setEditorState,
  setPendingSourceId,
  setMovingBlockId,
  setLoadingMessage,
  setSaveMessage,
}: UseRunFlowOptions) {
  const [playback, setPlayback] = useState<SimulationPlaybackState | null>(
    null,
  );
  const [runSource, setRunSource] = useState<SimulationRunSource | null>(null);
  const [runSummary, setRunSummary] = useState<RunSummaryPayload | null>(null);
  const [runFeedback, setRunFeedback] = useState<RunFeedback | null>(null);
  const [runPending, setRunPending] = useState(false);
  const [estimate, setEstimate] = useState<RunEstimateState>({
    status: "idle",
  });
  const runRequestInFlight = useRef(false);
  const runner = useMemo(
    () =>
      createRunFlowRunner({
        fetchFn,
        runEndpoint,
        verifyEndpoint,
        apiHint,
      }),
    [fetchFn, runEndpoint, verifyEndpoint, apiHint],
  );
  const lifecycleRef = useRef<RunFlowLifecycle | null>(null);
  if (lifecycleRef.current === null) {
    lifecycleRef.current = createRunFlowLifecycle();
  }
  const lifecycle = lifecycleRef.current;

  const estimateController = useMemo(
    () =>
      createRunEstimateController({
        fetchFn,
        runEndpoint,
        onState: setEstimate,
      }),
    [fetchFn, runEndpoint],
  );

  useEffect(() => () => lifecycle.dispose(), [lifecycle]);
  useEffect(() => {
    // StrictMode dev replays effects (setup → cleanup → setup) on the same
    // controller instance; without reactivation the estimate would stay
    // permanently disposed and the budget meter would never appear.
    estimateController.activate();
    return () => estimateController.dispose();
  }, [estimateController]);

  // Debounced output-size estimate on model/schedule edits. Invalid
  // schedules hide the meter (runs are blocked until they are fixed)
  // instead of showing a stale estimate.
  useEffect(() => {
    if (scheduleErrorFor(model)) {
      estimateController.cancel();
      setEstimate({ status: "idle" });
      return;
    }
    estimateController.schedule(createRunRequest(model));
  }, [model, estimateController]);

  useEffect(() => {
    const healthUrl = getHealthUrl(runEndpoint) ?? getHealthUrl(verifyEndpoint);
    if (!healthUrl) {
      return;
    }
    let cancelled = false;
    void fetchFn(healthUrl)
      .then((response) => {
        if (!cancelled && !response.ok) {
          // Liveness answered, so the API is reachable even when unhealthy.
          // CLI configuration is only knowable from a 503 at run time.
          setSaveMessage((previous) =>
            previous
              ? previous
              : withApiHint(
                  healthUrl,
                  `Go API is reachable but unhealthy (status ${response.status})`,
                  apiHint,
                ),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSaveMessage((previous) =>
            previous
              ? previous
              : withApiHint(healthUrl, "Cannot reach the Go API", apiHint),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [runEndpoint, verifyEndpoint, fetchFn, apiHint]);

  function cancelRun() {
    lifecycle.cancel();
  }

  async function startRun({
    bypassCache = false,
  }: { bypassCache?: boolean } = {}) {
    if (runRequestInFlight.current) {
      return;
    }

    const scheduleError = scheduleErrorFor(modelRef.current);
    if (scheduleError) {
      setPlayback(null);
      setRunSource(null);
      setRunFeedback({ status: "error", message: scheduleError });
      return;
    }

    const request = createRunRequest(modelRef.current);
    runRequestInFlight.current = true;
    setRunPending(true);
    setPlayback(null);
    setRunSource(null);
    setRunSummary(null);
    // Refresh the estimate immediately before running; a failure is
    // non-blocking (the run itself is judged by the real pre-flight).
    estimateController.refresh(request);
    setLoadingMessage("Running simulation…");
    setRunFeedback({ status: "submitting", message: "Submitting schematic…" });
    const signal = lifecycle.begin();

    try {
      const outcome = await runner.run(request, { signal, bypassCache });
      if (outcome.status === "success") {
        setRunSource(outcome.result.source);
        setRunSummary(outcome.result.summary ?? null);
        setRunFeedback({
          status: "completed",
          message:
            outcome.result.source === "demo"
              ? "Demo/sample events received."
              : outcome.cached
                ? "Replayed the cached result. Use Re-run to execute again."
                : "Run response received.",
        });
        setPlayback(
          setPlaybackSpeed(
            createPlaybackState(outcome.result.events),
            settings.defaultPlaybackSpeed,
          ),
        );
        // Results always land in Running, whatever view triggered the run.
        setEditorState(SimulationState.Running);
      } else {
        setRunSource(null);
        setRunFeedback(outcome.feedback);
      }
    } finally {
      runRequestInFlight.current = false;
      setRunPending(false);
      setLoadingMessage(null);
    }
  }

  async function handleModeChange(nextState: SimulationState) {
    // U7/R19: mode switches are disabled while a run is in flight so
    // results cannot land on the view the user just left. The guard also
    // covers programmatic calls.
    if (runRequestInFlight.current) {
      return;
    }
    setEditorState(nextState);
    setPendingSourceId(null);
    setMovingBlockId(null);
    if (nextState !== SimulationState.Running) {
      setPlayback((current) =>
        current ? setPlaybackPlaying(current, false) : current,
      );
      return;
    }

    await startRun();
  }

  return {
    playback,
    setPlayback,
    runSource,
    setRunSource,
    runSummary,
    setRunSummary,
    runFeedback,
    setRunFeedback,
    runPending,
    estimate,
    cancelRun,
    handleRerun: () => startRun({ bypassCache: true }),
    handleModeChange,
  };
}
