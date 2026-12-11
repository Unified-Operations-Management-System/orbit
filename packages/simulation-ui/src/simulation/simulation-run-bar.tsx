"use client";

import { Suspense, lazy, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import {
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  List,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  TrendingUp,
  X,
} from "lucide-react";
import {
  buildDayIndex,
  formatMegabytes,
  getBudgetFillPercent,
  getBudgetTone,
  getPlayedEvents,
  getPlaybackEndTime,
  getPlaybackStartTime,
  PLAYBACK_SPEEDS,
  resolveSnapshotDay,
  type BudgetTone,
  type FactoryResults,
  type RunSummaryPayload,
  type SimulationEvent,
  type SimulationPlaybackState,
  type SimulationRunSource,
} from "@orbit/sim-view";
import type { RunEstimateState } from "./hooks/use-run-flow";
import { EVENT_TONE_CLASSES, formatEvent } from "./event-format";
import { ResultsBoard } from "./orders-board";
import { useDialogFocus } from "./dialog-focus";
import { resolvePlaybackKeyAction } from "./playback-keys";

// Library-level lazy boundary (U2/R27): the stacks chart is a heavy
// auxiliary only needed when its dialog opens, so the initial editor
// bundle excludes it. `React.lazy` is bundler-agnostic (the demo shell
// keeps importing the editor statically, unchanged); tsup's ESM build
// emits the chart as a separate chunk, and src/index.ts deliberately
// does not re-export StacksChart so no static path pulls it back in.
const StacksChart = lazy(() =>
  import("./stacks-chart").then((module) => ({ default: module.StacksChart })),
);

function groupEventsByDay(
  events: readonly SimulationEvent[],
): Array<[number, SimulationEvent[]]> {
  const groups = new Map<number, SimulationEvent[]>();
  for (const event of events) {
    const day = Math.floor(event.time);
    const group = groups.get(day);
    if (group) {
      group.push(event);
    } else {
      groups.set(day, [event]);
    }
  }
  return [...groups.entries()];
}

export interface SimulationRunBarProps {
  playback: SimulationPlaybackState;
  source?: SimulationRunSource | null;
  /** Buffer capacities keyed by `${buffer}|${item}`, forwarded to the stacks chart. */
  capacities?: ReadonlyMap<string, number>;
  /** Client-derived run results (U6); enables the Results board dialog. */
  results?: FactoryResults | null;
  /** Trailing backend KPI summary (U8); preferred over derivations. */
  summary?: RunSummaryPayload | null;
  /** Debounced output-size estimate for the budget meter (U9). */
  estimate?: RunEstimateState | null;
  onPlaybackToggle(): void;
  onPlaybackSeek(time: number): void;
  onPlaybackRestart(): void;
  onPlaybackSpeedChange(speed: number): void;
  /** U7: bypass the replay cache and execute the design again. */
  onRerun?(): void;
}

/** R12: playback speed is expressed in simulated days per second. */
export function formatSpeedLabel(speed: number): string {
  return `${speed} day/s`;
}

/**
 * R12: one denominator for the slider max and the "Day N / M" label —
 * the last snapshot day when the stream has snapshots, otherwise the
 * last event time (demo streams).
 */
export function getPlaybackDayBounds(playback: SimulationPlaybackState): {
  start: number;
  end: number;
  maxDay: number;
} {
  const dayIndex = buildDayIndex(playback.events);
  const lastSnapshotDay = dayIndex.days[dayIndex.days.length - 1];
  const end = getPlaybackEndTime(playback);
  return {
    start: getPlaybackStartTime(playback),
    end,
    maxDay: lastSnapshotDay ?? end,
  };
}

const BUDGET_TONE_FILL: Record<BudgetTone, string> = {
  green: "bg-[var(--sim-status-completed)]",
  amber: "bg-[var(--sim-status-warning)]",
  red: "bg-[var(--sim-status-error)]",
};

const BUDGET_TONE_TEXT: Record<BudgetTone, string> = {
  green: "text-[var(--sim-status-completed-text)]",
  amber: "text-[var(--sim-status-warning-text)]",
  red: "text-[var(--sim-status-error-text)]",
};

export interface RunBudgetMeterProps {
  estimate?: RunEstimateState | null;
  /** Compact one-line form for the run bar; the schedule panel uses full. */
  compact?: boolean;
}

/**
 * Estimated run output vs the Go endpoint's 16 MiB budget (U9). Pure
 * presentation over `estimate`; a failed estimate renders "estimate
 * unavailable" and never blocks running.
 */
export function RunBudgetMeter({
  estimate,
  compact = false,
}: RunBudgetMeterProps) {
  if (!estimate || estimate.status === "idle") {
    return null;
  }
  if (estimate.status === "loading") {
    return (
      <p
        role="status"
        className="text-[10px] text-[var(--sim-text-muted)]"
      >
        Estimating output size…
      </p>
    );
  }
  if (estimate.status === "unavailable") {
    return (
      <p
        role="status"
        className="text-[10px] text-[var(--sim-text-muted)]"
        title="The estimate endpoint did not answer; running is still available."
      >
        estimate unavailable
      </p>
    );
  }

  const { estimatedBytes, budgetBytes } = estimate;
  const tone = getBudgetTone(estimatedBytes, budgetBytes);
  const fill = getBudgetFillPercent(estimatedBytes, budgetBytes);
  const overBudget = estimatedBytes >= budgetBytes;
  const label = `${formatMegabytes(estimatedBytes)} / ${formatMegabytes(budgetBytes)}`;

  if (compact) {
    return (
      <div
        className="flex items-center gap-2 text-[10px] text-[var(--sim-text-muted)]"
        title={`Estimated output ${label} (${Math.round((estimatedBytes / budgetBytes) * 100)}% of the 16 MiB run budget)`}
      >
        <span className="shrink-0 font-semibold uppercase tracking-wide">
          Output
        </span>
        <div
          role="meter"
          aria-label="Estimated run output budget"
          aria-valuemin={0}
          aria-valuemax={budgetBytes}
          aria-valuenow={estimatedBytes}
          className="h-1.5 w-24 overflow-hidden rounded-full bg-[var(--sim-surface-active)]"
        >
          <div
            className={`h-full ${BUDGET_TONE_FILL[tone]}`}
            style={{ width: `${fill}%` }}
          />
        </div>
        <span className={`shrink-0 font-mono ${BUDGET_TONE_TEXT[tone]}`}>
          {label}
        </span>
        {overBudget && (
          <span className="shrink-0 font-semibold text-[var(--sim-status-error-text)]">
            over budget
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1 text-xs text-[var(--sim-text-secondary)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">
          Estimated output
          {overBudget && (
            <span className="ml-2 font-semibold uppercase tracking-wide text-[var(--sim-status-error-text)]">
              over budget
            </span>
          )}
        </span>
        <span className={`font-mono ${BUDGET_TONE_TEXT[tone]}`}>{label}</span>
      </div>
      <div
        role="meter"
        aria-label="Estimated run output budget"
        aria-valuemin={0}
        aria-valuemax={budgetBytes}
        aria-valuenow={estimatedBytes}
        className="h-2 w-full overflow-hidden rounded-full bg-[var(--sim-surface-active)]"
      >
        <div
          className={`h-full ${BUDGET_TONE_FILL[tone]}`}
          style={{ width: `${fill}%` }}
        />
      </div>
      <p className="text-[10px] text-[var(--sim-text-muted)]">
        {overBudget
          ? "At or over the 16 MiB budget — reduce horizon or quantities before running."
          : `${Math.round((estimatedBytes / budgetBytes) * 100)}% of the 16 MiB run output budget.`}
      </p>
    </div>
  );
}

export function SimulationRunBar({
  playback,
  source,
  capacities,
  results,
  summary,
  estimate,
  onPlaybackToggle,
  onPlaybackSeek,
  onPlaybackRestart,
  onPlaybackSpeedChange,
  onRerun,
}: SimulationRunBarProps) {
  const [eventView, setEventView] = useState<"formatted" | "raw">("formatted");
  const [eventsOpen, setEventsOpen] = useState(false);
  const [stacksOpen, setStacksOpen] = useState(false);
  const [resultsOpen, setResultsOpen] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const stacksDialogRef = useRef<HTMLDivElement>(null);
  const resultsDialogRef = useRef<HTMLDivElement>(null);
  const playedEvents = getPlayedEvents(playback);
  const playbackStart = getPlaybackStartTime(playback);
  const playbackEnd = getPlaybackEndTime(playback);
  const dayIndex = buildDayIndex(playback.events);
  const snapshotDays = dayIndex.days;
  const hasSnapshots = snapshotDays.length > 0;
  const currentSnapshotDay = hasSnapshots
    ? resolveSnapshotDay(dayIndex, playback.currentTime)
    : undefined;
  const maxDay = getPlaybackDayBounds(playback).maxDay;
  const currentDayLabel = currentSnapshotDay ?? Math.floor(playback.currentTime);
  const previousDay = hasSnapshots
    ? [...snapshotDays]
        .reverse()
        .find((day) => day < (currentSnapshotDay ?? playback.currentTime))
    : Math.max(playbackStart, Math.floor(playback.currentTime) - 1);
  const nextDay = hasSnapshots
    ? snapshotDays.find((day) => day > playback.currentTime)
    : Math.min(playbackEnd, Math.floor(playback.currentTime) + 1);

  useDialogFocus({
    open: eventsOpen,
    containerRef: dialogRef,
    onClose: () => setEventsOpen(false),
  });

  useDialogFocus({
    open: stacksOpen,
    containerRef: stacksDialogRef,
    onClose: () => setStacksOpen(false),
  });

  function handlePlaybackKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target;
    const typing =
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        Boolean(target.closest("input, textarea, select, [role='textbox']")));
    const onButton =
      target instanceof Element && Boolean(target.closest("button"));
    const action = resolvePlaybackKeyAction(event.key, {
      typing,
      onButton,
      withModifier: event.ctrlKey || event.metaKey || event.altKey,
    });
    if (!action || playback.events.length === 0) {
      return;
    }
    event.preventDefault();
    switch (action) {
      case "toggle":
        onPlaybackToggle();
        return;
      case "previous-day":
        if (previousDay !== undefined) {
          onPlaybackSeek(previousDay);
        }
        return;
      case "next-day":
        if (nextDay !== undefined) {
          onPlaybackSeek(nextDay);
        }
        return;
      case "first-day":
        onPlaybackSeek(playbackStart);
        return;
      case "last-day":
        onPlaybackSeek(playbackEnd);
        return;
    }
  }

  useEffect(() => {
    if (resultsOpen) {
      resultsDialogRef.current?.focus();
    }
  }, [resultsOpen]);

  return (
    <>
      <section
        tabIndex={0}
        aria-label="Simulation playback. Space or K plays and pauses; arrow keys or comma and period step days; Home and End jump to the ends."
        onKeyDown={handlePlaybackKeyDown}
        className="absolute bottom-4 left-1/2 flex h-28 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 items-stretch gap-3 overflow-hidden rounded-xl border border-[var(--sim-panel-border-strong)] bg-[var(--sim-panel-bg)] px-4 py-2.5 text-xs text-[var(--sim-text-secondary)] shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)] max-sm:h-auto max-sm:flex-col"
      >
        <div className="flex min-w-0 flex-1 flex-col justify-center gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPlaybackToggle}
              disabled={playback.events.length === 0}
              aria-label={
                playback.isPlaying ? "Pause replay" : "Play replay"
              }
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[var(--sim-accent)] px-2 text-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              {playback.isPlaying ? (
                <Pause aria-hidden="true" size={14} />
              ) : (
                <Play aria-hidden="true" size={14} />
              )}
              {playback.isPlaying ? "Pause" : "Play"}
            </button>
            <button
              type="button"
              onClick={onPlaybackRestart}
              disabled={playback.events.length === 0}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--sim-panel-border)] px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RotateCcw aria-hidden="true" size={14} />
              Restart
            </button>
            {onRerun && (
              <button
                type="button"
                onClick={onRerun}
                title="Re-run the simulation, bypassing the cached result"
                className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--sim-panel-border)] px-2"
              >
                <RefreshCw aria-hidden="true" size={14} />
                Re-run
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                previousDay !== undefined && onPlaybackSeek(previousDay)
              }
              disabled={
                playback.events.length === 0 ||
                previousDay === undefined ||
                (!hasSnapshots && playback.currentTime <= playbackStart)
              }
              aria-label="Previous day"
              title="Previous day"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--sim-panel-border)] px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ChevronLeft aria-hidden="true" size={14} />
              Prev
            </button>
            <button
              type="button"
              onClick={() =>
                nextDay !== undefined && onPlaybackSeek(nextDay)
              }
              disabled={
                playback.events.length === 0 ||
                nextDay === undefined ||
                (!hasSnapshots && playback.currentTime >= playbackEnd)
              }
              aria-label="Next day"
              title="Next day"
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[var(--sim-panel-border)] px-2 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
              <ChevronRight aria-hidden="true" size={14} />
            </button>
            {source === "demo" && (
              <span
                role="status"
                className="shrink-0 rounded-full border border-[var(--sim-status-warning-border)] bg-[var(--sim-status-warning-bg)] px-2 py-1 text-[11px] font-semibold text-[var(--sim-status-warning-text)]"
              >
                Demo/sample events
              </span>
            )}
            <label className="ml-auto flex items-center gap-1.5">
              <span>Speed</span>
              <select
                aria-label="Replay speed"
                value={playback.speed}
                onChange={(event) =>
                  onPlaybackSpeedChange(Number(event.currentTarget.value))
                }
                className="h-8 rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-1.5"
              >
                {PLAYBACK_SPEEDS.map((speed) => (
                  <option key={speed} value={speed}>
                    {formatSpeedLabel(speed)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="flex items-center gap-2 font-mono">
            <span className="shrink-0">
              Day {currentDayLabel} / {maxDay}
            </span>
            <input
              type="range"
              aria-label="Seek simulation time"
              min={playbackStart}
              max={maxDay}
              step="1"
              value={playback.currentTime}
              disabled={
                playback.events.length === 0 || playbackStart === maxDay
              }
              onChange={(event) =>
                onPlaybackSeek(Number(event.currentTarget.value))
              }
              className="min-w-0 flex-1 accent-[var(--sim-accent)]"
            />
            <span className="shrink-0 text-[var(--sim-text-muted)]">
              {playedEvents.length}/{playback.events.length} events
            </span>
          </div>
          {/* One polite summary for day changes; individual event rows are
              plain so a long list is not read on every update. */}
          <p
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
          >
            Day {currentDayLabel} of {maxDay}. {playedEvents.length} of{" "}
            {playback.events.length} events played.
          </p>
          <RunBudgetMeter estimate={estimate} compact />
        </div>
        <div
          aria-hidden="true"
          className="w-px shrink-0 self-stretch bg-[var(--sim-panel-border)]"
        />
        <div className="flex w-52 shrink-0 flex-col items-stretch justify-center gap-1.5 max-sm:w-full">
          <div className="flex items-stretch gap-1.5">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setEventsOpen(true)}
              className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 text-xs font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
            >
              <List aria-hidden="true" size={15} />
              <span>View events</span>
              <span className="rounded-full bg-[var(--sim-surface-hover)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--sim-text-secondary)]">
                {playedEvents.length}/{playback.events.length}
              </span>
            </button>
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label="Stacks over time"
              title="Stacks over time"
              onClick={() => setStacksOpen(true)}
              className="inline-flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 text-xs font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
            >
              <TrendingUp aria-hidden="true" size={15} />
              <span>Stacks</span>
            </button>
          </div>
          <button
            type="button"
            aria-haspopup="dialog"
            disabled={!results}
            onClick={() => setResultsOpen(true)}
            title="Orders, scrap, utilization, and stock-outs"
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 text-[11px] font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)] disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ClipboardList aria-hidden="true" size={13} />
            <span>Results</span>
          </button>
        </div>
      </section>
      {eventsOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--sim-overlay-bg)] p-4 backdrop-blur-[1px]"
            onClick={() => setEventsOpen(false)}
          >
            <div
              ref={dialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="replay-events-title"
              onClick={(event) => event.stopPropagation()}
              className="flex max-h-[85vh] w-[min(44rem,100%)] flex-col overflow-hidden rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] text-[var(--sim-text-primary)] shadow-2xl outline-none"
            >
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--sim-panel-border-soft)] px-5 py-4">
                <div>
                  <h2
                    id="replay-events-title"
                    className="text-base font-semibold"
                  >
                    Replayed events
                  </h2>
                  <p className="mt-1 font-mono text-xs text-[var(--sim-text-muted)]">
                    {playedEvents.length} of {playback.events.length} played ·
                    t={playback.currentTime.toFixed(1)}
                  </p>
                  {source === "demo" && (
                    <p className="mt-1 text-xs font-semibold text-[var(--sim-status-warning-text)]">
                      Demo/sample events — not simulator output.
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <div
                    role="group"
                    aria-label="Event display format"
                    className="inline-flex rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-surface-bg)] p-0.5"
                  >
                    {(["formatted", "raw"] as const).map((view) => (
                      <button
                        key={view}
                        type="button"
                        aria-pressed={eventView === view}
                        onClick={() => setEventView(view)}
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          eventView === view
                            ? "bg-[var(--sim-panel-bg)] text-[var(--sim-accent-text)] shadow-sm"
                            : "text-[var(--sim-text-muted)] hover:text-[var(--sim-text-primary)]"
                        }`}
                      >
                        {view === "formatted" ? "Formatted" : "Raw"}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    aria-label="Close replayed events"
                    onClick={() => setEventsOpen(false)}
                    className="rounded-md p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                  >
                    <X aria-hidden="true" size={16} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                {playback.events.length > 0 ? (
                  eventView === "raw" ? (
                    <ol
                      aria-label="Replayed simulation events"
                      className="space-y-2"
                    >
                      {playedEvents.map((event) => (
                        <li
                          key={event.seq}
                          className="rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-surface-bg)] p-3"
                        >
                          <div className="flex items-center justify-between gap-3 font-medium">
                            <span>
                              #{event.seq} ·{" "}
                              {event.type.replace(/_/g, " ")}
                            </span>
                            <span className="shrink-0 font-mono text-[var(--sim-text-muted)]">
                              t={event.time}
                            </span>
                          </div>
                          <pre className="mt-1.5 whitespace-pre-wrap break-words font-mono text-xs">
                            {JSON.stringify(event.payload, null, 2)}
                          </pre>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <div
                      aria-label="Replayed simulation events"
                      className="space-y-5"
                    >
                      {groupEventsByDay(playedEvents).map(([day, dayEvents]) => (
                        <section key={day} aria-label={`Day ${day}`}>
                          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
                            Day {day}
                          </h3>
                          <ol className="space-y-2">
                            {dayEvents.map((event) => {
                              const formatted = formatEvent(event);
                              return (
                                <li
                                  key={event.seq}
                                  className={`rounded-lg border border-l-4 border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-3 py-2.5 ${EVENT_TONE_CLASSES[formatted.tone]}`}
                                >
                                  <div className="flex items-center justify-between gap-3">
                                    <span className="font-semibold text-[var(--sim-text-primary)]">
                                      #{event.seq} · {formatted.title}
                                    </span>
                                    <span className="shrink-0 font-mono text-[var(--sim-text-muted)]">
                                      t={event.time}
                                    </span>
                                  </div>
                                  <p className="mt-0.5 break-words text-sm text-[var(--sim-text-secondary)]">
                                    {formatted.summary}
                                  </p>
                                </li>
                              );
                            })}
                          </ol>
                        </section>
                      ))}
                    </div>
                  )
                ) : (
                  <p className="text-sm text-[var(--sim-text-muted)]">
                    No events were emitted for this run.
                  </p>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
      {stacksOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--sim-overlay-bg)] p-4 backdrop-blur-[1px]"
            onClick={() => setStacksOpen(false)}
          >
            <div
              ref={stacksDialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="stacks-over-time-title"
              onClick={(event) => event.stopPropagation()}
              className="flex max-h-[85vh] w-[min(44rem,100%)] flex-col overflow-hidden rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] text-[var(--sim-text-primary)] shadow-2xl outline-none"
            >
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--sim-panel-border-soft)] px-5 py-4">
                <div>
                  <h2
                    id="stacks-over-time-title"
                    className="text-base font-semibold"
                  >
                    Stacks over time
                  </h2>
                  <p className="mt-1 font-mono text-xs text-[var(--sim-text-muted)]">
                    Day {currentDayLabel} / {maxDay} · click the chart to
                    seek
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close stacks over time"
                  onClick={() => setStacksOpen(false)}
                  className="rounded-md p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                >
                  <X aria-hidden="true" size={16} />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <Suspense
                  fallback={
                    <p className="py-8 text-center text-sm text-[var(--sim-text-muted)]">
                      Loading stacks chart…
                    </p>
                  }
                >
                  <StacksChart
                    events={playback.events}
                    currentDay={playback.currentTime}
                    onPlaybackSeek={onPlaybackSeek}
                    capacities={capacities}
                    source={source}
                  />
                </Suspense>
              </div>
            </div>
          </div>,
          document.body,
        )}
      {resultsOpen && results &&
        createPortal(
          <div
            className="fixed inset-0 z-[70] flex items-center justify-center bg-[var(--sim-overlay-bg)] p-4 backdrop-blur-[1px]"
            onClick={() => setResultsOpen(false)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setResultsOpen(false);
              }
            }}
          >
            <div
              ref={resultsDialogRef}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-labelledby="run-results-title"
              onClick={(event) => event.stopPropagation()}
              className="flex max-h-[85vh] w-[min(52rem,100%)] flex-col overflow-hidden rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] text-[var(--sim-text-primary)] shadow-2xl outline-none"
            >
              <div className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--sim-panel-border-soft)] px-5 py-4">
                <div>
                  <h2
                    id="run-results-title"
                    className="text-base font-semibold"
                  >
                    Run results
                  </h2>
                  <p className="mt-1 text-xs text-[var(--sim-text-muted)]">
                    Day-scoped state samples the day-end snapshot; totals
                    exclude warmup days.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close run results"
                  onClick={() => setResultsOpen(false)}
                  className="rounded-md p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                >
                  <X aria-hidden="true" size={16} />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                <ResultsBoard results={results} summary={summary} />
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
