import { useState, type KeyboardEvent, type MouseEvent } from "react";
import {
  buildStackPanels,
  getDayTicks,
  getStacksOverTime,
  type SimulationEvent,
  type SimulationRunSource,
} from "@orbit/sim-view";

export interface StacksChartProps {
  events: readonly SimulationEvent[];
  currentDay: number;
  onPlaybackSeek?(day: number): void;
  /**
   * Buffer capacities keyed by `${buffer}|${item}` (editor builds this
   * from model buffer parts). Snapshot buffer names are block names or
   * compiled ids (`"<block>/buffer"`), so resolution falls back to
   * item-only matching — see `resolveStackCapacity` in sim-view.
   */
  capacities?: ReadonlyMap<string, number>;
  source?: SimulationRunSource | null;
}

// Categorical series palette (data colors, not theme surfaces). The near-
// black entry is lifted to a mid gray so it stays visible on dark panels.
const SERIES_COLORS = [
  "#0072B2",
  "#D55E00",
  "#009E73",
  "#CC79A7",
  "#E69F00",
  "#56B4E9",
  "#8A8D93",
  "#882255",
];

const WIDTH = 640;
const HEIGHT = 132;
const MARGIN = { top: 14, right: 16, bottom: 22, left: 52 };
const PLOT_WIDTH = WIDTH - MARGIN.left - MARGIN.right;
const PLOT_HEIGHT = HEIGHT - MARGIN.top - MARGIN.bottom;

type ScaleMode = "shared" | "auto";

export function StacksChart({
  events,
  currentDay,
  onPlaybackSeek,
  capacities,
  source,
}: StacksChartProps) {
  const [scaleMode, setScaleMode] = useState<ScaleMode>("shared");
  const [hoverDay, setHoverDay] = useState<number | null>(null);
  const [isolatedKey, setIsolatedKey] = useState<string | null>(null);
  const [hiddenKeys, setHiddenKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const panels = buildStackPanels(getStacksOverTime(events), capacities);

  if (events.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-[var(--sim-text-muted)]">
        No run yet — run a simulation to see stacks over time.
      </p>
    );
  }

  if (panels.length === 0) {
    return (
      <p className="py-8 text-center text-sm text-[var(--sim-text-muted)]">
        {source === "demo"
          ? "Demo stream has no day snapshots — stacks are derived from simulator day snapshots, so there is nothing to chart for this run."
          : "This run has no day snapshots — stacks are derived from day snapshots, so there is nothing to chart."}
      </p>
    );
  }

  let minDay = Number.POSITIVE_INFINITY;
  let maxDay = Number.NEGATIVE_INFINITY;
  let globalMax = 0;
  for (const panel of panels) {
    globalMax = Math.max(globalMax, panel.maxLevel);
    for (const point of panel.points) {
      minDay = Math.min(minDay, point.day);
      maxDay = Math.max(maxDay, point.day);
    }
  }
  const daySpan = maxDay - minDay;
  const sharedMax = globalMax > 0 ? globalMax : 1;
  const ticks = getDayTicks(minDay, maxDay);
  const clampDay = (day: number) =>
    Math.min(maxDay, Math.max(minDay, Math.round(day)));
  const cursorDay =
    hoverDay ??
    (Number.isFinite(currentDay) ? clampDay(currentDay) : minDay);

  // Scale hint: magnitudes differing by >10x read poorly on one shared
  // axis. The toggle defaults to shared; the hint suggests switching.
  const positiveMaxima = panels
    .map((panel) => panel.maxLevel)
    .filter((value) => value > 0);
  const magnitudeRatio =
    positiveMaxima.length >= 2
      ? Math.max(...positiveMaxima) / Math.min(...positiveMaxima)
      : 1;
  const showScaleHint = magnitudeRatio > 10 && scaleMode === "shared";

  const xForDay = (day: number) =>
    daySpan === 0
      ? MARGIN.left + PLOT_WIDTH / 2
      : MARGIN.left + ((day - minDay) / daySpan) * PLOT_WIDTH;

  function dayFromMouseEvent(event: MouseEvent<SVGSVGElement>): number | null {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width === 0) {
      return null;
    }
    const viewBoxX = ((event.clientX - rect.left) / rect.width) * WIDTH;
    const ratio = (viewBoxX - MARGIN.left) / PLOT_WIDTH;
    return clampDay(minDay + ratio * daySpan);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!onPlaybackSeek) {
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onPlaybackSeek(clampDay(cursorDay - 1));
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onPlaybackSeek(clampDay(cursorDay + 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      onPlaybackSeek(minDay);
    } else if (event.key === "End") {
      event.preventDefault();
      onPlaybackSeek(maxDay);
    }
  }

  function toggleSeries(key: string) {
    setHiddenKeys((current) => {
      const next = new Set(current);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  }

  const visiblePanels = panels.filter((panel) => !hiddenKeys.has(panel.key));
  const hoverReadout = visiblePanels
    .map((panel) => {
      const point =
        panel.points.find((candidate) => candidate.day === cursorDay) ??
        [...panel.points]
          .reverse()
          .find((candidate) => candidate.day <= cursorDay);
      return point ? `${panel.key}: ${point.level}` : null;
    })
    .filter((entry): entry is string => entry !== null);

  return (
    <div
      tabIndex={0}
      role="application"
      aria-label="Buffer stacks over time. Arrow keys seek by day; click a panel to seek."
      aria-description={`Current day ${cursorDay}. ${
        hoverReadout.length > 0
          ? hoverReadout.join(", ")
          : "No visible series values."
      }`}
      onKeyDown={handleKeyDown}
      className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-[var(--sim-accent)]"
    >
      <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--sim-text-muted)]">
        <span>
          Day {cursorDay}
          {hoverDay !== null ? " (hover)" : " (playback)"}
        </span>
        <div
          role="group"
          aria-label="Chart scale"
          className="inline-flex rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-surface-bg)] p-0.5"
        >
          {(
            [
              ["shared", "Shared scale"],
              ["auto", "Per-panel scale"],
            ] as const
          ).map(([mode, label]) => (
            <button
              key={mode}
              type="button"
              aria-pressed={scaleMode === mode}
              onClick={() => setScaleMode(mode)}
              className={`rounded px-2 py-1 text-xs font-medium ${
                scaleMode === mode
                  ? "bg-[var(--sim-panel-bg)] text-[var(--sim-accent-text)] shadow-sm"
                  : "text-[var(--sim-text-muted)] hover:text-[var(--sim-text-primary)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {showScaleHint && (
          <span className="text-[var(--sim-status-warning-text)]">
            Panel magnitudes differ by more than 10× — per-panel scale may
            read better.
          </span>
        )}
      </div>
      {hoverReadout.length > 0 && (
        <p className="mb-2 font-mono text-[11px] text-[var(--sim-text-secondary)]">
          {hoverReadout.join(" · ")}
        </p>
      )}

      {visiblePanels.length === 0 ? (
        <p className="py-6 text-center text-sm text-[var(--sim-text-muted)]">
          All series are hidden — click a legend entry to show it again.
        </p>
      ) : (
        visiblePanels.map((panel) => {
          const seriesIndex = panels.findIndex(
            (candidate) => candidate.key === panel.key,
          );
          const color = SERIES_COLORS[seriesIndex % SERIES_COLORS.length];
          const scaleMax =
            scaleMode === "shared"
              ? sharedMax
              : panel.maxLevel > 0
                ? panel.maxLevel
                : 1;
          const dimmed = isolatedKey !== null && isolatedKey !== panel.key;
          const yForLevel = (level: number) =>
            MARGIN.top + PLOT_HEIGHT - (level / scaleMax) * PLOT_HEIGHT;
          const path = panel.points
            .map(
              (point, pointIndex) =>
                `${pointIndex === 0 ? "M" : "L"} ${xForDay(point.day).toFixed(1)} ${yForLevel(point.level).toFixed(1)}`,
            )
            .join(" ");
          const hoverPoint =
            panel.points.find((point) => point.day === cursorDay) ??
            [...panel.points]
              .reverse()
              .find((point) => point.day <= cursorDay);
          return (
            <section key={panel.key} aria-label={`${panel.key} stacks over time`}>
              <h4 className="mt-3 flex items-baseline gap-2 text-xs font-semibold text-[var(--sim-text-secondary)]">
                <span className="font-mono">{panel.key}</span>
                <span className="font-normal text-[var(--sim-text-muted)]">
                  units
                  {panel.capacity !== undefined
                    ? ` · capacity ${panel.capacity}`
                    : ""}
                </span>
              </h4>
              <svg
                viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                className="w-full cursor-pointer"
                role="img"
                aria-label={`${panel.key} buffer level in units over days ${minDay} to ${maxDay}. Click to seek to a day.`}
                onMouseMove={(event) => {
                  const day = dayFromMouseEvent(event);
                  if (day !== null) {
                    setHoverDay(day);
                  }
                }}
                onMouseLeave={() => setHoverDay(null)}
                onClick={(event) => {
                  if (!onPlaybackSeek) {
                    return;
                  }
                  const day = dayFromMouseEvent(event);
                  if (day !== null) {
                    onPlaybackSeek(day);
                  }
                }}
                opacity={dimmed ? 0.15 : 1}
              >
                <title>{`${panel.key} — stacks over time (units)`}</title>
                {[0, 0.5, 1].map((fraction) => {
                  const level = scaleMax * fraction;
                  const y = yForLevel(level);
                  return (
                    <g key={fraction}>
                      <line
                        x1={MARGIN.left}
                        x2={MARGIN.left + PLOT_WIDTH}
                        y1={y}
                        y2={y}
                        style={{ stroke: "var(--sim-chart-grid)" }}
                        strokeWidth={1}
                      />
                      <text
                        x={MARGIN.left - 6}
                        y={y + 4}
                        textAnchor="end"
                        fontSize={11}
                        style={{ fill: "var(--sim-chart-axis)" }}
                      >
                        {Math.round(level)}
                      </text>
                    </g>
                  );
                })}
                <text
                  x={14}
                  y={MARGIN.top + PLOT_HEIGHT / 2}
                  textAnchor="middle"
                  fontSize={11}
                  style={{ fill: "var(--sim-chart-axis)" }}
                  transform={`rotate(-90 14 ${MARGIN.top + PLOT_HEIGHT / 2})`}
                >
                  units
                </text>
                {ticks.map((tick) => (
                  <g key={tick}>
                    <line
                      x1={xForDay(tick)}
                      x2={xForDay(tick)}
                      y1={MARGIN.top + PLOT_HEIGHT}
                      y2={MARGIN.top + PLOT_HEIGHT + 4}
                      style={{ stroke: "var(--sim-chart-axis)" }}
                      strokeWidth={1}
                    />
                    <text
                      x={xForDay(tick)}
                      y={HEIGHT - 6}
                      textAnchor="middle"
                      fontSize={10}
                      style={{ fill: "var(--sim-chart-axis)" }}
                    >
                      {tick}
                    </text>
                  </g>
                ))}
                {panel.capacity !== undefined && (
                  <g>
                    <line
                      x1={MARGIN.left}
                      x2={MARGIN.left + PLOT_WIDTH}
                      y1={yForLevel(panel.capacity)}
                      y2={yForLevel(panel.capacity)}
                      strokeDasharray="5 3"
                      strokeWidth={1.5}
                      style={{ stroke: "var(--sim-chart-capacity)" }}
                    />
                    <text
                      x={MARGIN.left + PLOT_WIDTH}
                      y={yForLevel(panel.capacity) - 4}
                      textAnchor="end"
                      fontSize={10}
                      style={{ fill: "var(--sim-chart-capacity)" }}
                    >
                      capacity {panel.capacity}
                    </text>
                  </g>
                )}
                <path
                  d={path}
                  fill="none"
                  stroke={color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                >
                  <title>{`${panel.key} — day ${cursorDay}`}</title>
                </path>
                {hoverPoint && (
                  <circle
                    cx={xForDay(hoverPoint.day)}
                    cy={yForLevel(hoverPoint.level)}
                    r={3.5}
                    fill={color}
                  >
                    <title>{`${panel.key} — day ${hoverPoint.day}: ${hoverPoint.level} units`}</title>
                  </circle>
                )}
                <line
                  x1={xForDay(cursorDay)}
                  x2={xForDay(cursorDay)}
                  y1={MARGIN.top}
                  y2={MARGIN.top + PLOT_HEIGHT}
                  strokeDasharray="4 3"
                  strokeWidth={2}
                  style={{ stroke: "var(--sim-chart-cursor)" }}
                />
              </svg>
            </section>
          );
        })
      )}

      <ul
        aria-label="Stack series legend. Hover to isolate, click to show or hide."
        className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[var(--sim-text-secondary)]"
      >
        {panels.map((panel, seriesIndex) => {
          const hidden = hiddenKeys.has(panel.key);
          return (
            <li key={panel.key}>
              <button
                type="button"
                aria-pressed={!hidden}
                aria-label={
                  hidden
                    ? `Show series ${panel.key}`
                    : `Hide series ${panel.key}`
                }
                onClick={() => toggleSeries(panel.key)}
                onMouseEnter={() => setIsolatedKey(panel.key)}
                onMouseLeave={() => setIsolatedKey(null)}
                onFocus={() => setIsolatedKey(panel.key)}
                onBlur={() => setIsolatedKey(null)}
                className={`flex items-center gap-1.5 rounded px-1 py-0.5 ${
                  hidden ? "opacity-45 line-through" : ""
                }`}
              >
                <span
                  aria-hidden="true"
                  className="inline-block h-2 w-4 rounded-full"
                  style={{
                    backgroundColor:
                      SERIES_COLORS[seriesIndex % SERIES_COLORS.length],
                  }}
                />
                <span className="font-mono">{panel.key}</span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[11px] text-[var(--sim-text-muted)]">
        Day axis shared across panels · hover crosshair follows the pointer,
        otherwise the playback day · click a panel or use ←/→ keys to seek.
      </p>
    </div>
  );
}
