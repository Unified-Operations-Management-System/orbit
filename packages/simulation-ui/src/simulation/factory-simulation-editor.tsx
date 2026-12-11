"use client";

import { useEffect, useRef, useState } from "react";
import {
  BLOCK_TYPE_COLORS,
  addScheduleOrder,
  clearGrid as clearGridModel,
  collectPartItems,
  createBlockConfigForType,
  createDemoSimulationModel,
  createRunRequest,
  createScheduleOrder,
  createSimulationModel,
  deleteBlockTemplate,
  deletePartTemplate,
  deriveDailyStateForBlock,
  deriveResults,
  formatScheduleErrors,
  getBlockType,
  getScheduleErrors,
  getSnapshotAtDay,
  deleteBlock,
  deleteWire,
  parseDesignEnvelope,
  parseScheduleNumberField,
  PLAYBACK_SPEEDS,
  parseEditorStorage,
  parseSchematicModel,
  removeBlockPart,
  removeScheduleOrder,
  renameBlock,
  renameBlockTemplate,
  renamePartTemplate,
  replaceSchedule,
  reverseWire,
  setScheduleCalendar,
  SimulationState,
  seekPlayback,
  setPlaybackPlaying,
  setPlaybackSpeed,
  switchBlockKind,
  tryConnectBlocks,
  tryMoveBlock,
  tryPlaceBlock,
  updateBlockConfig,
  updateScheduleField,
  updateScheduleOrder,
  updateWireDelay,
  updateWireEndpoints,
  upsertBlockPart,
  type BlockType,
  type FactoryPart,
  type FactoryPartType,
  type BlockTemplate,
  type SimulationBlock,
  type SimulationModel,
  type GridPosition,
  type PartTemplate,
  type ScheduleCalendar,
  type ScheduleFieldError,
  type SimulationSchedule,
} from "@orbit/sim-view";
import { defaultFetchFn } from "./hooks/api-hint";
import {
  DEFAULT_STORAGE_KEY_PREFIX,
  defaultStorage,
  isPlaybackSpeed,
  useEditorStorage,
  type EditorStorageAdapter,
} from "./hooks/use-editor-storage";
import { usePlaybackTimer } from "./hooks/use-playback-timer";
import {
  activateDiagnosticBlock,
  matchDiagnosticBlockId,
  restartPlayback,
  useRunFlow,
  type RunDiagnostic,
  type RunEstimateState,
} from "./hooks/use-run-flow";
import { useUndo } from "./hooks/use-undo";
import {
  BlockInspector,
  type InspectedConnection,
} from "./block-inspector";
import { ConnectionInspector } from "./connection-inspector";
import { SimulationFrame } from "./simulation-frame";
import { RunBudgetMeter, SimulationRunBar } from "./simulation-run-bar";
import { SimulationGrid } from "./simulation-grid";
import { SimulationModeControl } from "./simulation-mode-control";
import { NewPartDialog, PartEditor } from "./part-editor";
import { ResultsStrip } from "./results-strip";
import {
  FlaskConical,
  Download,
  Keyboard,
  Moon,
  Pencil,
  Plus,
  Redo2,
  Save,
  Settings2,
  Sun,
  Trash2,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import { useDialogFocus } from "./dialog-focus";

export type { EditorStorageAdapter } from "./hooks/use-editor-storage";

/**
 * Single source for the shortcuts help dialog. Keep in lockstep with
 * `keyboard-nav.ts` / `playback-keys.ts` (the pure keymaps) and the
 * editor's window-level handler.
 */
const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; description: string }>;
}> = [
  {
    title: "Editor",
    items: [
      { keys: ["Ctrl/Cmd", "S"], description: "Save the design" },
      { keys: ["Ctrl/Cmd", "C"], description: "Copy the inspected block" },
      { keys: ["Ctrl/Cmd", "V"], description: "Paste the copied block" },
      { keys: ["Ctrl/Cmd", "Z"], description: "Undo" },
      { keys: ["Ctrl/Cmd", "Shift", "Z"], description: "Redo" },
      { keys: ["Ctrl/Cmd", "Y"], description: "Redo (alternate)" },
      { keys: ["Esc"], description: "Cancel placement, wiring, or fullscreen" },
    ],
  },
  {
    title: "Grid",
    items: [
      { keys: ["Tab"], description: "Focus the grid and its first block" },
      {
        keys: ["←", "→", "↑", "↓"],
        description: "Move the focus cursor between cells and blocks",
      },
      {
        keys: ["Enter", "Space"],
        description:
          "Start a connection from the focused block, complete it on another block, or place the armed block type on an empty cell",
      },
      {
        keys: ["Delete", "Backspace"],
        description: "Delete the focused block or selected connection",
      },
      {
        keys: ["←", "→", "↑", "↓"],
        description: "In move mode, nudge the block one cell",
      },
      { keys: ["+", "="], description: "Zoom in" },
      { keys: ["−", "_"], description: "Zoom out" },
      { keys: ["0"], description: "Reset zoom and position" },
      { keys: ["Space", "drag"], description: "Pan with the mouse" },
    ],
  },
  {
    title: "Playback (run bar focused)",
    items: [
      { keys: ["Space", "K"], description: "Play or pause" },
      { keys: ["←", ","], description: "Previous day" },
      { keys: ["→", "."], description: "Next day" },
      { keys: ["Home", "End"], description: "Jump to the first or last day" },
    ],
  },
  {
    title: "Connections and charts",
    items: [
      { keys: ["Enter", "Space"], description: "Select a focused connection" },
      {
        keys: ["Delete", "Backspace"],
        description: "Delete a focused connection",
      },
      {
        keys: ["←", "→"],
        description: "Seek by a day in the stacks chart",
      },
      {
        keys: ["Home", "End"],
        description: "Jump to the first or last chart day",
      },
    ],
  },
];

const PART_TYPE_LABELS: Record<FactoryPart["type"], string> = {
  source: "Source",
  processor: "Processor",
  buffer: "Buffer",
  sink: "Sink",
};

function isBlockType(value: string): value is BlockType {
  return (
    value === "source" ||
    value === "assembler" ||
    value === "buffer" ||
    value === "destination"
  );
}

function findPastePosition(
  model: ReturnType<typeof createSimulationModel>,
  source: SimulationBlock,
): GridPosition | undefined {
  let closest: GridPosition | undefined;
  let closestDistance = Number.POSITIVE_INFINITY;
  const preferred = { column: source.column + 1, row: source.row };
  const occupied = new Set(
    model.blocks.map((block) => `${block.column},${block.row}`),
  );
  for (let row = 0; row < 128; row += 1) {
    for (let column = 0; column < 128; column += 1) {
      if (occupied.has(`${column},${row}`)) {
        continue;
      }
      const distance =
        Math.abs(column - preferred.column) + Math.abs(row - preferred.row);
      if (distance < closestDistance) {
        closest = { column, row };
        closestDistance = distance;
      }
    }
  }
  return closest;
}

interface SchedulePanelProps {
  model: SimulationModel;
  onChange(schedule: SimulationSchedule): void;
  onDraftErrorsChange(errors: ScheduleFieldError[]): void;
  onSelectBlock(blockId: string): void;
  /** Debounced output-size estimate shown as a budget meter. */
  estimate?: RunEstimateState | null;
}

interface OrderIdInputProps {
  value: string;
  label: string;
  onCommit(next: string): void;
}

/**
 * Order ids are row keys, so committing each keystroke would remount the
 * row and drop focus. The draft stays local and commits on blur or Enter.
 */
function OrderIdInput({ value, label, onCommit }: OrderIdInputProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);
  return (
    <input
      aria-label={label}
      type="text"
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        if (draft !== value) {
          onCommit(draft);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        }
      }}
      className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
    />
  );
}

function calendarWindowSummary(calendar: ScheduleCalendar): string {
  if (calendar.windows.length === 0) {
    return `period ${calendar.periodDays} days · no working days`;
  }
  const windows = calendar.windows
    .map((window) => `${window.startDay}–${window.endDay}`)
    .join(", ");
  return `period ${calendar.periodDays} days · runs days ${windows}`;
}

/**
 * The single schedule surface (Edit-mode palette tab). Numeric fields are
 * text-backed so blank means "omit and use the backend default"; invalid
 * text stays visible with a field error and is reported upward so save/run
 * preflight can name it. Orders use stable ids for keys and item
 * autocomplete from across all block parts; calendars are listed with a
 * jump to the block inspector's working-days editor.
 */
function SchedulePanel({
  model,
  onChange,
  onDraftErrorsChange,
  onSelectBlock,
  estimate,
}: SchedulePanelProps) {
  const schedule = model.schedule;
  const items = collectPartItems(model.blocks);
  const [horizonDraft, setHorizonDraft] = useState(
    schedule?.horizonDays?.toString() ?? "",
  );
  const [warmupDraft, setWarmupDraft] = useState(
    schedule?.warmupDays?.toString() ?? "",
  );
  const [seedDraft, setSeedDraft] = useState(
    schedule?.seed?.toString() ?? "",
  );
  const draftErrorsChangeRef = useRef(onDraftErrorsChange);
  draftErrorsChangeRef.current = onDraftErrorsChange;

  useEffect(() => {
    setHorizonDraft(schedule?.horizonDays?.toString() ?? "");
  }, [schedule?.horizonDays]);
  useEffect(() => {
    setWarmupDraft(schedule?.warmupDays?.toString() ?? "");
  }, [schedule?.warmupDays]);
  useEffect(() => {
    setSeedDraft(schedule?.seed?.toString() ?? "");
  }, [schedule?.seed]);

  const modelErrors = schedule
    ? getScheduleErrors(
        schedule,
        model.blocks.map((block) => block.id),
      )
    : [];
  const draftErrors = (
    [
      ["horizonDays", horizonDraft],
      ["warmupDays", warmupDraft],
      ["seed", seedDraft],
    ] as const
  )
    .map(([field, raw]): ScheduleFieldError | null => {
      const parsed = parseScheduleNumberField(field, raw);
      return parsed.error ? { field, message: parsed.error } : null;
    })
    .filter((error): error is ScheduleFieldError => error !== null);
  useEffect(() => {
    draftErrorsChangeRef.current(draftErrors);
    // Draft text is the source of these errors; model errors flow through
    // scheduleErrorFor independently.
  }, [horizonDraft, warmupDraft, seedDraft]);
  useEffect(() => () => draftErrorsChangeRef.current([]), []);
  const allErrors = [...modelErrors, ...draftErrors].filter(
    (error, index, errors) =>
      errors.findIndex(
        (candidate) =>
          candidate.field === error.field &&
          candidate.message === error.message,
      ) === index,
  );
  const errorsFor = (field: string) =>
    allErrors.filter((error) => error.field === field);

  function commitNumberField(
    field: "horizonDays" | "warmupDays" | "seed",
    raw: string,
  ) {
    const parsed = parseScheduleNumberField(field, raw);
    if (parsed.error) {
      return;
    }
    const next = updateScheduleField(model, field, parsed.value);
    if (next.schedule) {
      onChange(next.schedule);
    }
  }

  function addOrder() {
    const next = addScheduleOrder(
      model,
      createScheduleOrder(schedule?.orders ?? [], items[0] ?? "widget"),
    );
    if (next.schedule) {
      onChange(next.schedule);
    }
  }

  function commitOrderText(
    orderId: string,
    field: "id" | "item",
    value: string,
  ) {
    const next = updateScheduleOrder(model, orderId, { [field]: value });
    if (next.schedule) {
      onChange(next.schedule);
    }
  }

  function commitOrderNumber(
    orderId: string,
    field: "quantity" | "releaseDay" | "dueDay" | "priority",
    raw: string,
  ) {
    const text = raw.trim();
    if (text.length === 0) {
      if (field === "dueDay" || field === "priority") {
        const next = updateScheduleOrder(model, orderId, { [field]: undefined });
        if (next.schedule) {
          onChange(next.schedule);
        }
      }
      return;
    }
    const value = Number(text);
    if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value)) {
      return;
    }
    const next = updateScheduleOrder(model, orderId, { [field]: value });
    if (next.schedule) {
      onChange(next.schedule);
    }
  }

  function removeOrder(orderId: string) {
    const next = removeScheduleOrder(model, orderId);
    if (next.schedule) {
      onChange(next.schedule);
    }
  }

  const calendars = schedule?.calendars ?? [];
  const orders = schedule?.orders ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1 py-1 text-[var(--sim-text-primary)]">
      <datalist id="schedule-order-items">
        {items.map((item) => (
          <option key={item} value={item} />
        ))}
      </datalist>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">Simulation schedule</h3>
          <p className="mt-0.5 text-xs text-[var(--sim-text-muted)]">
            Sent with simulation runs and saved with the design. Blank fields
            use the backend defaults (horizon 365 days, warmup 0, seed 1).
          </p>
        </div>
        <button
          type="button"
          onClick={addOrder}
          className="rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 py-1.5 text-xs font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
        >
          <Plus aria-hidden="true" className="mr-1 inline" size={13} />
          Add order
        </button>
      </div>

      <RunBudgetMeter estimate={estimate} />

      <div className="grid gap-3 sm:grid-cols-3">
        {(
          [
            ["horizonDays", "Horizon days", horizonDraft, setHorizonDraft],
            ["warmupDays", "Warmup days", warmupDraft, setWarmupDraft],
            ["seed", "Seed", seedDraft, setSeedDraft],
          ] as const
        ).map(([field, label, draft, setDraft]) => {
          const fieldErrors = errorsFor(field);
          return (
            <label
              key={field}
              className="block text-xs font-medium text-[var(--sim-text-secondary)]"
            >
              {label}
              <input
                aria-label={label}
                type="text"
                inputMode="numeric"
                value={draft}
                placeholder="default"
                aria-invalid={fieldErrors.length > 0}
                onChange={(event) => {
                  const raw = event.currentTarget.value;
                  setDraft(raw);
                  commitNumberField(field, raw);
                }}
                className={`mt-1 block h-9 w-full rounded-md border px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] ${
                  fieldErrors.length > 0
                    ? "border-[var(--sim-status-error-border)]"
                    : "border-[var(--sim-panel-border)]"
                }`}
              />
              {fieldErrors.map((error) => (
                <span
                  key={error.message}
                  role="alert"
                  className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                >
                  {error.message}
                </span>
              ))}
            </label>
          );
        })}
      </div>

      <section aria-labelledby="schedule-orders-title">
        <h4
          id="schedule-orders-title"
          className="text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]"
        >
          Orders
        </h4>
        {orders.length === 0 ? (
          <p className="mt-1 text-xs text-[var(--sim-text-muted)]">
            No orders. Runs use no order deadline requirements.
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            {orders.map((order, index) => {
              const orderError = (attribute: string) =>
                allErrors.find(
                  (error) => error.field === `orders.${index}.${attribute}`,
                )?.message;
              return (
                <fieldset
                  key={order.id}
                  className="rounded-lg border border-[var(--sim-panel-border)] p-2"
                >
                  <legend className="px-1 text-xs font-medium text-[var(--sim-text-secondary)]">
                    Order {index + 1}
                  </legend>
                  <div className="grid gap-2 sm:grid-cols-3">
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      ID
                      <OrderIdInput
                        value={order.id}
                        label={`Order ${index + 1} ID`}
                        onCommit={(next) =>
                          commitOrderText(order.id, "id", next)
                        }
                      />
                      {orderError("id") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("id")}
                        </span>
                      )}
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Item
                      <input
                        aria-label={`Order ${index + 1} item`}
                        type="text"
                        list="schedule-order-items"
                        value={order.item}
                        onChange={(event) =>
                          commitOrderText(
                            order.id,
                            "item",
                            event.currentTarget.value,
                          )
                        }
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                      />
                      {orderError("item") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("item")}
                        </span>
                      )}
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Quantity
                      <input
                        aria-label={`Order ${index + 1} quantity`}
                        type="text"
                        inputMode="numeric"
                        value={order.quantity}
                        onChange={(event) =>
                          commitOrderNumber(
                            order.id,
                            "quantity",
                            event.currentTarget.value,
                          )
                        }
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                      />
                      {orderError("quantity") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("quantity")}
                        </span>
                      )}
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Release day
                      <input
                        aria-label={`Order ${index + 1} release day`}
                        type="text"
                        inputMode="numeric"
                        value={order.releaseDay}
                        onChange={(event) =>
                          commitOrderNumber(
                            order.id,
                            "releaseDay",
                            event.currentTarget.value,
                          )
                        }
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                      />
                      {orderError("releaseDay") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("releaseDay")}
                        </span>
                      )}
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Due day (optional)
                      <input
                        aria-label={`Order ${index + 1} due day`}
                        type="text"
                        inputMode="numeric"
                        value={order.dueDay ?? ""}
                        placeholder="none"
                        onChange={(event) =>
                          commitOrderNumber(
                            order.id,
                            "dueDay",
                            event.currentTarget.value,
                          )
                        }
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                      />
                      {orderError("dueDay") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("dueDay")}
                        </span>
                      )}
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Priority (optional)
                      <input
                        aria-label={`Order ${index + 1} priority`}
                        type="text"
                        inputMode="numeric"
                        value={order.priority ?? ""}
                        placeholder="none"
                        onChange={(event) =>
                          commitOrderNumber(
                            order.id,
                            "priority",
                            event.currentTarget.value,
                          )
                        }
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                      />
                      {orderError("priority") && (
                        <span
                          role="alert"
                          className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                        >
                          {orderError("priority")}
                        </span>
                      )}
                    </label>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove order ${index + 1}`}
                    onClick={() => removeOrder(order.id)}
                    className="mt-2 rounded-md px-2 py-1 text-xs font-medium text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)]"
                  >
                    Remove order
                  </button>
                </fieldset>
              );
            })}
          </div>
        )}
      </section>

      <section aria-labelledby="schedule-calendars-title">
        <h4
          id="schedule-calendars-title"
          className="text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]"
        >
          Working days
        </h4>
        <p className="mt-1 text-xs text-[var(--sim-text-muted)]">
          Select a block below to edit its period and windows in the block
          inspector. Blocks without a calendar run every day.
        </p>
        {calendars.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-[var(--sim-panel-border)] p-2.5 text-xs text-[var(--sim-text-muted)]">
            No block calendars. Every block runs every day.
          </p>
        ) : (
          <ul className="mt-2 space-y-1">
            {calendars.map((calendar) => {
              const block = model.blocks.find(
                (candidate) => candidate.id === calendar.blockId,
              );
              return (
                <li key={calendar.blockId}>
                  <button
                    type="button"
                    onClick={() => onSelectBlock(calendar.blockId)}
                    className="flex w-full min-w-0 items-baseline justify-between gap-3 rounded-md border border-[var(--sim-panel-border)] px-2.5 py-1.5 text-left hover:bg-[var(--sim-surface-hover)]"
                  >
                    <span className="min-w-0 truncate text-xs font-medium text-[var(--sim-text-primary)]">
                      {block?.config.name ?? calendar.blockId}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--sim-text-muted)]">
                      {calendarWindowSummary(calendar)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {allErrors.length > 0 && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--sim-status-error-border)] bg-[var(--sim-status-error-bg)] p-2.5 text-xs text-[var(--sim-status-error-text)]"
        >
          <p className="font-semibold">
            Saving and running are blocked until the schedule is valid.
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {Array.from(
              new Set(allErrors.map((error) => error.message)),
            ).map((message) => (
              <li key={message}>{message}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

const DIAGNOSTIC_SEVERITY_CLASSES: Record<
  NonNullable<RunDiagnostic["severity"]>,
  string
> = {
  error:
    "bg-[var(--sim-status-error-bg)] text-[var(--sim-status-error-text)]",
  warning:
    "bg-[var(--sim-status-warning-bg)] text-[var(--sim-status-warning-text)]",
  info: "bg-[var(--sim-surface-hover)] text-[var(--sim-text-muted)]",
};

export interface RunDiagnosticsListProps {
  diagnostics: readonly RunDiagnostic[];
  blocks: readonly SimulationBlock[];
  onSelectBlock(blockId: string): void;
}

/**
 * Structured 422 diagnostics (U8 shape) with the U7 fallback: legacy
 * plain-string entries carry only a message and render as plain list
 * items. Object entries show severity styling, the muted schema path,
 * and the message; an entry resolvable to a block becomes a button that
 * selects that block. Selection leaves the current mode unchanged, so
 * the inspector shows the offending block without leaving Run.
 */
export function RunDiagnosticsList({
  diagnostics,
  blocks,
  onSelectBlock,
}: RunDiagnosticsListProps) {
  return (
    <ul className="space-y-1.5">
      {diagnostics.map((entry, index) => {
        const blockId = matchDiagnosticBlockId(entry, blocks);
        return (
          <li
            key={`${index}-${entry.path ?? ""}-${entry.message}`}
            className="flex flex-wrap items-baseline gap-x-2 gap-y-1 break-words"
          >
            {entry.severity && (
              <span
                className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${DIAGNOSTIC_SEVERITY_CLASSES[entry.severity]}`}
              >
                {entry.severity}
              </span>
            )}
            {entry.path && (
              <span className="shrink-0 font-mono text-[10px] text-[var(--sim-text-muted)]">
                {entry.path}
              </span>
            )}
            {blockId ? (
              <button
                type="button"
                onClick={() =>
                  activateDiagnosticBlock(entry, blocks, onSelectBlock)
                }
                title={`Select block ${blockId}`}
                className="text-left underline decoration-dotted underline-offset-2 hover:no-underline"
              >
                {entry.message}
              </button>
            ) : (
              <span>{entry.message}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface FactorySimulationEditorProps {
  runEndpoint?: string;
  verifyEndpoint?: string;
  storage?: EditorStorageAdapter;
  storageKeyPrefix?: string;
  fetchFn?: typeof fetch;
  apiHint?: string;
}

export function FactorySimulationEditor({
  runEndpoint = "/api/v1/runs",
  verifyEndpoint = "/api/v1/verify",
  storage = defaultStorage,
  storageKeyPrefix = DEFAULT_STORAGE_KEY_PREFIX,
  fetchFn = defaultFetchFn,
  apiHint,
}: FactorySimulationEditorProps) {
  const [state, setState] = useState(SimulationState.Edit);
  const [pendingSourceId, setPendingSourceId] = useState<string | null>(null);
  const [movingBlockId, setMovingBlockId] = useState<string | null>(null);
  // Text-backed fields can hold a value too invalid to commit to the model
  // (for example "abc"). The schedule panel reports those drafts here so
  // save/run preflight still names the offending field.
  const scheduleDraftErrorsRef = useRef<ScheduleFieldError[]>([]);

  function scheduleErrorFor(current: SimulationModel): string | null {
    const modelErrors = current.schedule
      ? getScheduleErrors(
          current.schedule,
          current.blocks.map((block) => block.id),
        )
      : [];
    const errors = [...modelErrors, ...scheduleDraftErrorsRef.current];
    if (errors.length === 0) {
      return null;
    }
    return `${formatScheduleErrors(errors)} Saving and running are blocked until the schedule is valid.`;
  }

  const {
    model,
    modelRef,
    commitModel,
    templates,
    templatesRef,
    commitTemplates,
    partTemplates,
    partTemplatesRef,
    commitPartTemplates,
    settings,
    updateSettings,
    loadingMessage,
    setLoadingMessage,
    saveMessage,
    setSaveMessage,
    saveDesign,
  } = useEditorStorage({
    storage,
    storageKeyPrefix,
    fetchFn,
    verifyEndpoint,
    apiHint,
    scheduleErrorFor,
  });
  const {
    playback,
    setPlayback,
    runSource,
    setRunSource,
    runSummary,
    runFeedback,
    setRunFeedback,
    runPending,
    estimate,
    cancelRun,
    handleRerun,
    handleModeChange,
  } = useRunFlow({
    fetchFn,
    runEndpoint,
    verifyEndpoint,
    apiHint,
    model,
    modelRef,
    settings,
    scheduleErrorFor,
    setState,
    setPendingSourceId,
    setMovingBlockId,
    setLoadingMessage,
    setSaveMessage,
  });
  usePlaybackTimer(playback, setPlayback);
  const {
    pushUndo,
    clearUndo,
    undoLast,
    redoLast,
    canUndo,
    canRedo,
  } = useUndo();

  const [createdPart, setCreatedPart] = useState<PartTemplate | null>(null);
  const [paletteTab, setPaletteTab] = useState<
    "blocks" | "parts" | "schedule"
  >("blocks");
  const [newPartDialogOpen, setNewPartDialogOpen] = useState(false);
  const newPartTargetBlockId = useRef<string | null>(null);
  const copiedBlock = useRef<SimulationBlock | null>(null);
  const [sampleLoadPending, setSampleLoadPending] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [placementTemplateId, setPlacementTemplateId] = useState<string | null>(
    null,
  );
  const [confirmClear, setConfirmClear] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");
  const [newTemplateType, setNewTemplateType] = useState<BlockType>("assembler");
  const [addTemplateError, setAddTemplateError] = useState("");
  const [templateError, setTemplateError] = useState<string | null>(null);
  const [renamingTemplate, setRenamingTemplate] = useState<{
    kind: "part" | "block";
    id: string;
    name: string;
  } | null>(null);
  const [pendingTemplateDelete, setPendingTemplateDelete] = useState<{
    kind: "part" | "block";
    id: string;
  } | null>(null);
  const addTemplateDialogRef = useRef<HTMLDialogElement>(null);
  const settingsDialogRef = useRef<HTMLDialogElement>(null);
  const shortcutsDialogRef = useRef<HTMLDialogElement>(null);
  const sampleConfirmRef = useRef<HTMLDivElement>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useDialogFocus({
    open: shortcutsOpen,
    containerRef: shortcutsDialogRef,
    onClose: () => {
      shortcutsDialogRef.current?.close();
      setShortcutsOpen(false);
    },
  });

  useDialogFocus({
    open: sampleLoadPending,
    containerRef: sampleConfirmRef,
    onClose: () => setSampleLoadPending(false),
  });
  const importInputRef = useRef<HTMLInputElement>(null);
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  const nextBlockId = useRef(1);
  const nextWireId = useRef(1);
  const inspectedBlockId = movingBlockId ?? hoveredBlockId ?? selectedBlockId;
  const inspectedBlockIndex = model.blocks.findIndex(
    (block) => block.id === inspectedBlockId,
  );
  const inspectedBlock = model.blocks[inspectedBlockIndex];
  const inspectedWire =
    movingBlockId || hoveredBlockId
      ? undefined
      : model.wires.find((wire) => wire.id === selectedWireId);
  // Running and Viewing share the same read-only playback wiring (U6/R14):
  // Viewing used to gate every run derivation on Running, so it rendered an
  // idle grid with no snapshots. Editing stays gated on Edit elsewhere.
  const playbackVisible =
    state === SimulationState.Running || state === SimulationState.Viewing;
  const playbackSnapshot =
    playbackVisible && playback
      ? getSnapshotAtDay(playback.events, playback.currentTime)
      : undefined;
  const inspectedDailyState =
    inspectedBlock && playbackSnapshot
      ? deriveDailyStateForBlock(playbackSnapshot, inspectedBlock)
      : null;
  // Client-derived results (U6). Memoized inside sim-view by events,
  // schedule, and warmup identity, so playback ticks reuse one derivation.
  const results = playback
    ? deriveResults(playback.events, model.schedule, {
        warmupDays: model.schedule?.warmupDays ?? 0,
      })
    : null;
  // Buffer capacities for the stacks chart capacity lines, keyed by
  // `${buffer}|${item}` from model buffer parts. Both block id and block
  // name are registered because snapshot buffer names are block names or
  // compiled ids ("<block>/buffer") — sim-view's resolver additionally
  // falls back to item-only matching.
  const bufferCapacities = (() => {
    const capacities = new Map<string, number>();
    for (const block of model.blocks) {
      for (const part of block.config.parts) {
        if (part.type === "buffer") {
          capacities.set(`${block.id}|${part.item}`, part.capacity);
          capacities.set(`${block.config.name}|${part.item}`, part.capacity);
        }
      }
    }
    return capacities;
  })();

  const wireFromBlock = inspectedWire
    ? model.blocks.find((block) => block.id === inspectedWire.from)
    : undefined;
  const wireToBlock = inspectedWire
    ? model.blocks.find((block) => block.id === inspectedWire.to)
    : undefined;
  const connectedConnections: InspectedConnection[] = inspectedBlock
    ? model.wires
        .filter(
          (wire) =>
            wire.from === inspectedBlock.id || wire.to === inspectedBlock.id,
        )
        .map((wire) => {
          const connectedBlockId =
            wire.from === inspectedBlock.id ? wire.to : wire.from;
          const fromBlock = model.blocks.find(
            (block) => block.id === wire.from,
          );
          const toBlock = model.blocks.find((block) => block.id === wire.to);
          const connectedBlock = model.blocks.find(
            (block) => block.id === connectedBlockId,
          );
          if (!fromBlock || !toBlock || !connectedBlock) {
            return undefined;
          }
          return {
            wireId: wire.id,
            connectedBlockId,
            connectedBlockName: connectedBlock.config.name,
            fromName: fromBlock.config.name,
            toName: toBlock.config.name,
          };
        })
        .filter(
          (connection): connection is InspectedConnection =>
            connection !== undefined,
        )
    : [];

  function commitSchedule(schedule: SimulationSchedule) {
    const current = modelRef.current;
    const next = replaceSchedule(current, schedule);
    if (next === current) {
      return;
    }
    pushUndo(current);
    commitModel(next);
  }

  function handleCalendarChange(
    blockId: string,
    calendar: ScheduleCalendar | null,
  ) {
    const current = modelRef.current;
    const next = setScheduleCalendar(current, blockId, calendar);
    if (next === current) {
      return;
    }
    pushUndo(current);
    commitModel(next);
  }

  function handleScheduleDraftErrors(errors: ScheduleFieldError[]) {
    scheduleDraftErrorsRef.current = errors;
  }

  function handleExportSchematic() {
    // Run-request shape: {schematic} alone when there is no schedule, or
    // {schematic, scenario} when the design carries one — so re-importing
    // the file restores the schedule instead of silently dropping it.
    const design = createRunRequest(modelRef.current);
    const blob = new Blob([JSON.stringify(design, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "factory-design.json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setSaveMessage(
      design.scenario
        ? "Exported factory-design.json with its schedule."
        : "Exported factory-design.json.",
    );
  }

  async function handleImportFile(file: File) {
    try {
      const text = await file.text();
      const value: unknown = JSON.parse(text);
      const stored = parseEditorStorage(
        typeof value === "string" ? value : JSON.stringify(value),
      );
      if (stored) {
        commitModel(stored.model);
        commitTemplates(stored.templates);
        commitPartTemplates(stored.parts);
      } else {
        const envelope = parseDesignEnvelope(value);
        if (envelope) {
          if (!envelope.ok) {
            throw new Error(envelope.reason);
          }
          commitModel(envelope.model);
        } else {
          const imported = parseSchematicModel(value);
          if (!imported) {
            throw new Error(
              "not a valid factory design, factory schematic, or editor export",
            );
          }
          commitModel(imported);
        }
      }
      scheduleDraftErrorsRef.current = [];
      clearUndo();
      setPlayback(null);
      setRunSource(null);
      setRunFeedback(null);
      setSelectedBlockId(null);
      setHoveredBlockId(null);
      setSelectedWireId(null);
      setPendingSourceId(null);
      setMovingBlockId(null);
      setPlacementTemplateId(null);
      setSaveMessage("Imported design from file.");
    } catch (error) {
      setSaveMessage(
        error instanceof Error
          ? `Import failed: ${error.message}.`
          : "Import failed: file is not a valid factory design.",
      );
    } finally {
      if (importInputRef.current) {
        importInputRef.current.value = "";
      }
    }
  }

  function isTextEntry(target: EventTarget | null) {
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select, [role='textbox'], dialog"))
    );
  }

  useEffect(() => {
    function handleEditorShortcuts(event: KeyboardEvent) {
      if (event.key === "Escape" && !isTextEntry(event.target)) {
        if (fullscreen) {
          setFullscreen(false);
          return;
        }
        setPendingSourceId(null);
        setPlacementTemplateId(null);
        setConfirmClear(false);
        return;
      }
      if (isTextEntry(event.target)) {
        return;
      }
      if (state !== SimulationState.Edit) {
        return;
      }

      const modifierPressed = event.ctrlKey || event.metaKey;
      if (
        modifierPressed &&
        !event.shiftKey &&
        event.key.toLowerCase() === "s"
      ) {
        event.preventDefault();
        void saveDesign();
        return;
      }
      if (modifierPressed && event.key.toLowerCase() === "c" && inspectedBlock) {
        event.preventDefault();
        copiedBlock.current = {
          ...inspectedBlock,
          config: {
            ...inspectedBlock.config,
            parts: [...inspectedBlock.config.parts],
          },
        };
        setSaveMessage(`${inspectedBlock.config.name} copied. Press Ctrl+V to place it.`);
        return;
      }
      if (modifierPressed && event.key.toLowerCase() === "v") {
        const source = copiedBlock.current;
        if (!source) {
          return;
        }
        event.preventDefault();
        const position = findPastePosition(modelRef.current, source);
        if (!position) {
          setSaveMessage("No empty grid cell is available for this block.");
          return;
        }
        const id = createBlockId(modelRef.current);
        const prior = modelRef.current;
        const placed = tryPlaceBlock(prior, id, position, source.config);
        if (!placed.ok) {
          setSaveMessage(placed.reason);
          return;
        }
        pushUndo(prior);
        commitModel(placed.value);
        setSelectedBlockId(id);
        setSelectedWireId(null);
        setSaveMessage(`${source.config.name} pasted onto the grid.`);
        return;
      }

      if (
        modifierPressed &&
        event.key.toLowerCase() === "z" &&
        !event.shiftKey
      ) {
        const nextModel = undoLast(modelRef.current);
        if (!nextModel) {
          return;
        }
        event.preventDefault();
        commitModel(nextModel);
        reconcileSelection(nextModel);
        return;
      }
      if (
        modifierPressed &&
        (event.key.toLowerCase() === "y" ||
          (event.shiftKey && event.key.toLowerCase() === "z"))
      ) {
        const nextModel = redoLast(modelRef.current);
        if (!nextModel) {
          return;
        }
        event.preventDefault();
        commitModel(nextModel);
        reconcileSelection(nextModel);
      }
    }

    window.addEventListener("keydown", handleEditorShortcuts);
    return () => window.removeEventListener("keydown", handleEditorShortcuts);
  }, [inspectedBlock, settings, state, fullscreen, canUndo, canRedo]);

  function reconcileSelection(next: SimulationModel) {
    const blockIds = new Set(next.blocks.map((block) => block.id));
    const wireIds = new Set(next.wires.map((wire) => wire.id));
    setSelectedBlockId((current) =>
      current && blockIds.has(current) ? current : null,
    );
    setHoveredBlockId((current) =>
      current && blockIds.has(current) ? current : null,
    );
    setMovingBlockId((current) =>
      current && blockIds.has(current) ? current : null,
    );
    setPendingSourceId((current) =>
      current && blockIds.has(current) ? current : null,
    );
    setSelectedWireId((current) =>
      current && wireIds.has(current) ? current : null,
    );
  }

  function handleUndo() {
    const nextModel = undoLast(modelRef.current);
    if (!nextModel) {
      return;
    }
    commitModel(nextModel);
    reconcileSelection(nextModel);
  }

  function handleRedo() {
    const nextModel = redoLast(modelRef.current);
    if (!nextModel) {
      return;
    }
    commitModel(nextModel);
    reconcileSelection(nextModel);
  }

  function handlePlace(position: GridPosition) {
    const template = templates.find(
      (candidate) => candidate.id === placementTemplateId,
    );
    const defaultType = placementTemplateId?.startsWith("default:")
      ? placementTemplateId.slice("default:".length)
      : undefined;
    const config =
      template?.config ??
      (defaultType && isBlockType(defaultType)
        ? createBlockConfigForType(
            `${defaultType[0].toUpperCase()}${defaultType.slice(1)} ${modelRef.current.blocks.length + 1}`,
            defaultType,
          )
        : undefined);
    const id = createBlockId(modelRef.current);
    const prior = modelRef.current;
    const placed = tryPlaceBlock(prior, id, position, config);
    if (!placed.ok) {
      setSaveMessage(placed.reason);
      return;
    }
    pushUndo(prior);
    commitModel(placed.value);
    setSelectedBlockId(id);
    if (template || config) {
      setSaveMessage(`${config?.name} placed. Choose another palette block or press Esc.`);
    }
  }

  function createBlockId(current: typeof model) {
    const existing = new Set(current.blocks.map((block) => block.id));
    let id = "";
    do {
      id = `block-${nextBlockId.current++}`;
    } while (existing.has(id));
    return id;
  }

  function handleCopyBlock(block = inspectedBlock) {
    if (!block) {
      return;
    }
    copiedBlock.current = {
      ...block,
      config: { ...block.config, parts: [...block.config.parts] },
    };
    setSaveMessage(`${block.config.name} copied. Press Ctrl+V to place it.`);
  }

  async function handleSaveTemplate() {
    if (!inspectedBlock) {
      return;
    }
    const template: BlockTemplate = {
      id: `template-${Date.now()}-${templatesRef.current.length + 1}`,
      config: {
        ...inspectedBlock.config,
        parts: [...inspectedBlock.config.parts],
      },
    };
    commitTemplates([...templatesRef.current, template]);
    if (await saveDesign()) {
      setSaveMessage(
        `Saved "${template.config.name}" to browser storage and block configurations.`,
      );
    }
  }

  function openAddTemplate() {
    setNewTemplateName("");
    setNewTemplateType("assembler");
    setAddTemplateError("");
    addTemplateDialogRef.current?.showModal();
  }

  function openNewPartDialog(targetBlockId: string | null = null) {
    newPartTargetBlockId.current = targetBlockId;
    setNewPartDialogOpen(true);
  }

  async function saveNewPart(name: string, part: FactoryPart) {
    if (
      partTemplatesRef.current.some(
        (template) =>
          template.name.trim().toLocaleLowerCase() ===
          name.trim().toLocaleLowerCase(),
      )
    ) {
      setSaveMessage(`A saved part named "${name}" already exists.`);
      return;
    }

    const template: PartTemplate = {
      id: `part-${Date.now()}-${partTemplatesRef.current.length + 1}`,
      name,
      part,
    };
    commitPartTemplates([...partTemplatesRef.current, template]);
    setCreatedPart(template);

    const targetBlockId = newPartTargetBlockId.current;
    if (targetBlockId) {
      const currentBlock = modelRef.current.blocks.find(
        (block) => block.id === targetBlockId,
      );
      if (currentBlock) {
        const updatedParts = [
          ...currentBlock.config.parts.filter(
            (existing) => existing.type !== part.type,
          ),
          part,
        ];
        const currentModel = modelRef.current;
        const nextModel = updateBlockConfig(currentModel, targetBlockId, {
          parts: updatedParts,
        });
        if (nextModel !== currentModel) {
          pushUndo(currentModel);
          commitModel(nextModel);
        }
      }
    } else {
      setPaletteTab("parts");
    }
    newPartTargetBlockId.current = null;
    setNewPartDialogOpen(false);
    if (await saveDesign()) {
      setSaveMessage(
        `Saved "${name}" to the part palette${targetBlockId ? " and selected it for the block" : ""}.`,
      );
    }
  }

  async function addTemplate() {
    const name = newTemplateName.trim();
    if (!name) {
      setAddTemplateError("Enter a name for this block type.");
      return;
    }
    if (
      templatesRef.current.some(
        (template) =>
          template.config.name.trim().toLocaleLowerCase() ===
          name.toLocaleLowerCase(),
      )
    ) {
      setAddTemplateError("A saved block type already uses that name.");
      return;
    }

    const template: BlockTemplate = {
      id: `template-${Date.now()}-${templatesRef.current.length + 1}`,
      config: createBlockConfigForType(name, newTemplateType),
    };
    commitTemplates([...templatesRef.current, template]);
    setPlacementTemplateId(template.id);
    addTemplateDialogRef.current?.close();
    if (await saveDesign()) {
      setSaveMessage(`Added "${name}" to the block palette.`);
    }
  }

  function handleMoveBlock(
    blockId: string,
    position: GridPosition,
    options?: { keepMoveMode?: boolean },
  ) {
    const current = modelRef.current;
    const result = tryMoveBlock(current, blockId, position);
    if (!result.ok) {
      setSaveMessage(result.reason);
      return;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
    }
    if (!options?.keepMoveMode) {
      setMovingBlockId((current) => (current === blockId ? null : current));
    }
    setHoveredBlockId(null);
    setSelectedBlockId(blockId);
  }

  function handleDeleteBlock() {
    if (!inspectedBlock) {
      return;
    }
    handleDeleteBlockById(inspectedBlock.id);
  }

  function handleDeleteBlockById(blockId: string) {
    const current = modelRef.current;
    const block = current.blocks.find(
      (candidate) => candidate.id === blockId,
    );
    if (!block) {
      return;
    }

    const nextModel = deleteBlock(current, blockId);
    if (nextModel === current) {
      return;
    }
    pushUndo(current);
    commitModel(nextModel);
    setSelectedBlockId((currentId) => (currentId === blockId ? null : currentId));
    setHoveredBlockId((currentId) => (currentId === blockId ? null : currentId));
    setMovingBlockId((currentId) => (currentId === blockId ? null : currentId));
    setPendingSourceId((currentId) => (currentId === blockId ? null : currentId));
    setSelectedWireId(null);
    setSaveMessage(`Deleted ${block.config.name}. Press Ctrl+Z to undo.`);
  }

  function handleWireBlock(blockId: string) {
    if (!pendingSourceId) {
      setPendingSourceId(blockId);
      return;
    }

    if (pendingSourceId === blockId) {
      setPendingSourceId(null);
      setSaveMessage("Connection cancelled: a block cannot connect to itself.");
      return;
    }

    const wireId = `wire-${nextWireId.current++}`;
    const current = modelRef.current;
    const result = tryConnectBlocks(current, wireId, pendingSourceId, blockId);
    setPendingSourceId(null);
    if (!result.ok) {
      setSaveMessage(result.reason);
      return;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
      setSaveMessage("Connection created. Press Ctrl+Z to undo.");
    }
  }

  function handleDragConnect(fromId: string, targetId: string | null) {
    if (targetId === null) {
      setSaveMessage(
        "Connection cancelled: drop the handle on another block to connect.",
      );
      return;
    }
    if (fromId === targetId) {
      setSaveMessage("Connection cancelled: a block cannot connect to itself.");
      return;
    }
    const wireId = `wire-${nextWireId.current++}`;
    const current = modelRef.current;
    const result = tryConnectBlocks(current, wireId, fromId, targetId);
    if (!result.ok) {
      setSaveMessage(result.reason);
      return;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
      setSaveMessage("Connection created. Press Ctrl+Z to undo.");
    }
  }

  function clearInspectorHover() {
    setHoveredBlockId(null);
  }

  function closeInspector() {
    setHoveredBlockId(null);
    setSelectedBlockId(null);
    setSelectedWireId(null);
  }

  function loadDemoFactory() {
    commitModel(createDemoSimulationModel());
    clearUndo();
    setPlayback(null);
    setRunSource(null);
    setRunFeedback(null);
    setSelectedBlockId(null);
    setHoveredBlockId(null);
    setSelectedWireId(null);
    setPendingSourceId(null);
    setMovingBlockId(null);
    setPlacementTemplateId(null);
    setSampleLoadPending(false);
  }

  function requestLoadSample() {
    if (settings.confirmBeforeLoadSample) {
      setSampleLoadPending(true);
      return;
    }
    loadDemoFactory();
  }

  function clearGrid() {
    const current = modelRef.current;
    const next = clearGridModel(current);
    if (next === current) {
      setConfirmClear(false);
      return;
    }
    pushUndo(current);
    commitModel(next);
    setPlayback(null);
    setRunSource(null);
    setRunFeedback(null);
    setSelectedBlockId(null);
    setHoveredBlockId(null);
    setSelectedWireId(null);
    setPendingSourceId(null);
    setMovingBlockId(null);
    setPlacementTemplateId(null);
    setConfirmClear(false);
    setSaveMessage(
      "Grid cleared. Press Ctrl+Z to undo; save to keep the empty design after restart.",
    );
  }

  function handlePartsChange(blockId: string, parts: FactoryPart[]) {
    const current = modelRef.current;
    const next = updateBlockConfig(current, blockId, { parts });
    if (next !== current) {
      pushUndo(current);
      commitModel(next);
    }
  }

  function handleBlockConfigChange(
    blockId: string,
    updates: Partial<SimulationBlock["config"]>,
  ) {
    const current = modelRef.current;
    const next = updateBlockConfig(current, blockId, updates);
    if (next !== current) {
      pushUndo(current);
      commitModel(next);
    }
  }

  function handleRenameBlock(oldId: string, nextId: string): string | null {
    const current = modelRef.current;
    const result = renameBlock(current, oldId, nextId);
    if (!result.ok) {
      return result.reason;
    }
    if (result.value === current) {
      return null;
    }
    pushUndo(current);
    commitModel(result.value);
    setSelectedBlockId((id) => (id === oldId ? nextId : id));
    setHoveredBlockId((id) => (id === oldId ? nextId : id));
    setMovingBlockId((id) => (id === oldId ? nextId : id));
    setPendingSourceId((id) => (id === oldId ? nextId : id));
    setSaveMessage(
      `Renamed block "${oldId}" to "${nextId}"; wires and calendars updated.`,
    );
    return null;
  }

  function handlePositionChange(
    blockId: string,
    position: GridPosition,
  ): string | null {
    const current = modelRef.current;
    const result = tryMoveBlock(current, blockId, position);
    if (!result.ok) {
      return result.reason;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
    }
    return null;
  }

  function handlePartApply(
    blockId: string,
    part: FactoryPart,
  ): string | null {
    const current = modelRef.current;
    const result = upsertBlockPart(current, blockId, part);
    if (!result.ok) {
      return result.reason;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
    }
    return null;
  }

  function handlePartRemove(blockId: string, type: FactoryPartType) {
    const current = modelRef.current;
    const next = removeBlockPart(current, blockId, type);
    if (next !== current) {
      pushUndo(current);
      commitModel(next);
      setSaveMessage(`Removed ${type} part from the block.`);
    }
  }

  function handleKindChange(
    blockId: string,
    kind: BlockType | "custom",
  ): string | null {
    const current = modelRef.current;
    const result = switchBlockKind(current, blockId, kind);
    if (!result.ok) {
      return result.reason;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
      if (kind !== "custom") {
        const targetPartType =
          kind === "assembler"
            ? "processor"
            : kind === "destination"
              ? "sink"
              : kind;
        const block = result.value.blocks.find((b) => b.id === blockId);
        const kept = block?.config.parts.filter(
          (part) => part.type !== targetPartType,
        );
        if (kept && kept.length > 0) {
          setSaveMessage(
            `Switched machine type; kept ${kept
              .map((part) => part.type)
              .join(", ")} part(s) for manual review.`,
          );
        }
      }
    }
    return null;
  }

  function handleApplyPartTemplate(template: PartTemplate) {
    if (!inspectedBlock) {
      setSaveMessage("Select a block before applying a saved part.");
      return;
    }
    const current = modelRef.current;
    const result = upsertBlockPart(current, inspectedBlock.id, template.part);
    if (!result.ok) {
      setSaveMessage(result.reason);
      return;
    }
    if (result.value === current) {
      setSaveMessage(
        `"${template.name}" matches the block's ${template.part.type} part already.`,
      );
      return;
    }
    pushUndo(current);
    commitModel(result.value);
    setSaveMessage(
      `Applied "${template.name}" to ${inspectedBlock.config.name}.`,
    );
  }

  async function commitRenameTemplate(
    kind: "part" | "block",
    id: string,
    name: string,
  ) {
    if (kind === "part") {
      const result = renamePartTemplate(partTemplatesRef.current, id, name);
      if (!result.ok) {
        setTemplateError(result.reason);
        return;
      }
      commitPartTemplates(result.value);
    } else {
      const result = renameBlockTemplate(templatesRef.current, id, name);
      if (!result.ok) {
        setTemplateError(result.reason);
        return;
      }
      commitTemplates(result.value);
    }
    setRenamingTemplate(null);
    setTemplateError(null);
    if (await saveDesign()) {
      setSaveMessage("Renamed the saved template.");
    }
  }

  async function confirmDeleteTemplate() {
    if (!pendingTemplateDelete) {
      return;
    }
    const { kind, id } = pendingTemplateDelete;
    setPendingTemplateDelete(null);
    if (kind === "part") {
      const template = partTemplatesRef.current.find((entry) => entry.id === id);
      if (!template) {
        return;
      }
      commitPartTemplates(deletePartTemplate(partTemplatesRef.current, id));
      if (createdPart?.id === id) {
        setCreatedPart(null);
      }
      setSaveMessage(
        `Deleted saved part "${template.name}"; assigned block copies are unaffected.`,
      );
    } else {
      const template = templatesRef.current.find((entry) => entry.id === id);
      if (!template) {
        return;
      }
      commitTemplates(deleteBlockTemplate(templatesRef.current, id));
      if (placementTemplateId === id) {
        setPlacementTemplateId(null);
      }
      setSaveMessage(
        `Deleted block type "${template.config.name}"; placed blocks are unaffected.`,
      );
    }
    if (await saveDesign()) {
      setSaveMessage("Template deletion saved on this device.");
    }
  }

  function handleSelectBlock(blockId: string) {
    setSelectedWireId(null);
    setSelectedBlockId(blockId);
  }

  function handleSelectWire(wireId: string) {
    setHoveredBlockId(null);
    setSelectedBlockId(null);
    setMovingBlockId(null);
    setPendingSourceId(null);
    setSelectedWireId(wireId);
  }

  function handleReverseWire() {
    if (!inspectedWire) {
      return;
    }

    const current = modelRef.current;
    const nextModel = reverseWire(current, inspectedWire.id);
    if (nextModel !== current) {
      pushUndo(current);
      commitModel(nextModel);
    }
  }

  function handleDeleteWire() {
    if (!inspectedWire) {
      return;
    }
    handleDeleteWireById(inspectedWire.id);
  }

  function handleDeleteWireById(wireId: string) {
    const current = modelRef.current;
    const nextModel = deleteWire(current, wireId);
    if (nextModel !== current) {
      pushUndo(current);
      commitModel(nextModel);
      setSelectedWireId(null);
    }
  }

  function handleWireDelayChange(delayTicks: number) {
    if (!inspectedWire) {
      return;
    }

    const current = modelRef.current;
    const nextModel = updateWireDelay(current, inspectedWire.id, delayTicks);
    if (nextModel !== current) {
      pushUndo(current);
      commitModel(nextModel);
    }
  }

  function handleWireEndpointChange(endpoints: {
    from?: string;
    to?: string;
  }): string | null {
    if (!inspectedWire) {
      return "No connection is selected.";
    }
    const current = modelRef.current;
    const result = updateWireEndpoints(current, inspectedWire.id, endpoints);
    if (!result.ok) {
      return result.reason;
    }
    if (result.value !== current) {
      pushUndo(current);
      commitModel(result.value);
      setSaveMessage("Connection endpoints updated. Press Ctrl+Z to undo.");
    }
    return null;
  }

  return (
    <SimulationFrame
      state={state}
      ariaBusy={loadingMessage !== null}
      darkMode={settings.darkMode}
    >
      {playbackVisible && results && playback && (
        <ResultsStrip
          results={results}
          currentTime={playback.currentTime}
          summary={runSummary}
        />
      )}
      <div
        onMouseLeave={clearInspectorHover}
        className={
          fullscreen
            ? "absolute inset-0 flex min-h-0 items-center justify-center"
            : "absolute left-1/2 top-14 bottom-36 flex w-[min(1104px,calc(100%-2rem))] max-lg:w-full -translate-x-1/2 min-h-0 items-center justify-center gap-4"
        }
      >
        <SimulationGrid
          model={model}
          state={state}
          playbackEvents={
            playbackVisible ? (playback?.events ?? []) : []
          }
          playbackTime={
            playbackVisible ? (playback?.currentTime ?? 0) : 0
          }
          pendingSourceId={pendingSourceId}
          movingBlockId={movingBlockId}
          activeBlockId={inspectedBlock?.id ?? null}
          activeWireId={selectedWireId}
          placementArmed={Boolean(placementTemplateId)}
          expandToFill={fullscreen}
          onToggleFullscreen={() => setFullscreen((value) => !value)}
          onPlace={handlePlace}
          onMoveBlock={handleMoveBlock}
          onWireBlock={handleWireBlock}
          onDragConnect={handleDragConnect}
          onDeleteBlock={handleDeleteBlockById}
          onDeleteWire={handleDeleteWireById}
          onSelectBlock={handleSelectBlock}
          onSelectWire={handleSelectWire}
          onHoverBlock={setHoveredBlockId}
          onCancelWire={() => setPendingSourceId(null)}
        />
        <div
          className={
            fullscreen
              ? "absolute bottom-4 right-4 top-4 z-20 overflow-y-auto [&>aside]:max-h-none [&>aside]:w-80"
              : "contents max-lg:absolute max-lg:inset-x-2 max-lg:bottom-36 max-lg:top-14 max-lg:z-20 max-lg:overflow-y-auto max-lg:[&>aside]:max-h-none max-lg:[&>aside]:w-full"
          }
        >
        {inspectedWire && wireFromBlock && wireToBlock ? (
          <ConnectionInspector
            fromBlock={wireFromBlock}
            toBlock={wireToBlock}
            blocks={model.blocks}
            delayTicks={inspectedWire.delayTicks}
            editable={state === SimulationState.Edit}
            onDelayChange={handleWireDelayChange}
            onEndpointChange={handleWireEndpointChange}
            onClose={closeInspector}
            onDelete={handleDeleteWire}
            onReverse={handleReverseWire}
            onSelectBlock={handleSelectBlock}
          />
        ) : (
          <BlockInspector
            block={inspectedBlock ?? null}
            blockNumber={inspectedBlock ? inspectedBlockIndex + 1 : null}
            totalBlocks={model.blocks.length}
            connectedConnections={connectedConnections}
            dailyState={inspectedDailyState}
            editable={state === SimulationState.Edit}
            moveMode={Boolean(
              inspectedBlock && movingBlockId === inspectedBlock.id,
            )}
            onChange={
              inspectedBlock
                ? (updates) =>
                    handleBlockConfigChange(inspectedBlock.id, updates)
                : undefined
            }
            onRenameBlock={
              inspectedBlock
                ? (nextId) => handleRenameBlock(inspectedBlock.id, nextId)
                : undefined
            }
            onPositionChange={
              inspectedBlock
                ? (position) =>
                    handlePositionChange(inspectedBlock.id, position)
                : undefined
            }
            onPartApply={
              inspectedBlock
                ? (part) => handlePartApply(inspectedBlock.id, part)
                : undefined
            }
            onPartRemove={
              inspectedBlock
                ? (type) => handlePartRemove(inspectedBlock.id, type)
                : undefined
            }
            onKindChange={
              inspectedBlock
                ? (kind) => handleKindChange(inspectedBlock.id, kind)
                : undefined
            }
            onClose={closeInspector}
            onDelete={handleDeleteBlock}
            onSelectBlock={handleSelectBlock}
            onSelectWire={handleSelectWire}
            onMoveModeChange={(enabled) => {
              if (!inspectedBlock) {
                return;
              }
              setMovingBlockId(enabled ? inspectedBlock.id : null);
              setPendingSourceId(null);
            }}
            onCopy={() => handleCopyBlock(inspectedBlock)}
            onSaveTemplate={handleSaveTemplate}
            calendar={
              inspectedBlock
                ? (model.schedule?.calendars.find(
                    (entry) => entry.blockId === inspectedBlock.id,
                  ) ?? null)
                : null
            }
            onCalendarChange={
              inspectedBlock
                ? (calendar) =>
                    handleCalendarChange(inspectedBlock.id, calendar)
                : undefined
            }
          />
        )}
        </div>
      </div>
      {saveMessage && (
        <div
          role="status"
          style={{
            bottom:
              state === SimulationState.Edit && paletteTab === "schedule"
                ? "calc(clamp(16rem, 44vh, 24rem) + 1.5rem)"
                : "9rem",
          }}
          className="absolute left-1/2 z-20 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 rounded-lg border border-neutral-200 bg-white/95 px-3 py-2 text-xs text-neutral-600 shadow-sm"
        >
          <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">
            {saveMessage}
          </p>
        </div>
      )}
      {playbackVisible ? (
        playback ? (
          <SimulationRunBar
            playback={playback}
            source={runSource}
            capacities={bufferCapacities}
            results={results}
            summary={runSummary}
            estimate={estimate}
            onPlaybackToggle={() =>
              setPlayback((current) =>
                current
                  ? setPlaybackPlaying(current, !current.isPlaying)
                  : current,
              )
            }
            onPlaybackSeek={(time) =>
              setPlayback((current) =>
                current ? seekPlayback(current, time) : current,
              )
            }
            onPlaybackRestart={() =>
              setPlayback((current) =>
                current ? restartPlayback(current) : current,
              )
            }
            onPlaybackSpeedChange={(speed) =>
              setPlayback((current) =>
                current ? setPlaybackSpeed(current, speed) : current,
              )
            }
            onRerun={handleRerun}
          />
        ) : runFeedback ? (
          <div
            role={runFeedback.status === "error" ? "alert" : "status"}
            aria-live={runFeedback.status === "error" ? "assertive" : "polite"}
            className={`absolute bottom-4 left-1/2 flex max-h-72 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 flex-col gap-2 overflow-y-auto rounded-xl border px-4 py-3 text-xs shadow-sm ${
              runFeedback.status === "error"
                ? "border-red-200 bg-red-50 text-red-800"
                : runFeedback.status === "cancelled"
                  ? "border-neutral-300 bg-neutral-50 text-neutral-700"
                  : "border-neutral-200 bg-white/95 text-neutral-600"
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <p className="font-semibold">
                {runFeedback.status === "error"
                  ? "Run failed"
                  : runFeedback.status === "cancelled"
                    ? "Run cancelled"
                    : "Running simulation"}
              </p>
              {runPending && (
                <button
                  type="button"
                  onClick={cancelRun}
                  className="shrink-0 rounded-md border border-current/30 px-2 py-1 text-[11px] font-medium hover:bg-white/60"
                >
                  Cancel run
                </button>
              )}
            </div>
            <p className="whitespace-pre-wrap break-words">
              {runFeedback.message}
            </p>
            {runFeedback.guidance && (
              <p className="whitespace-pre-wrap break-words font-medium">
                {runFeedback.guidance}
              </p>
            )}
            {runFeedback.errors && runFeedback.errors.length > 0 && (
              <RunDiagnosticsList
                diagnostics={runFeedback.errors}
                blocks={model.blocks}
                onSelectBlock={handleSelectBlock}
              />
            )}
            {runFeedback.details && (
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md border border-current/20 bg-white/70 p-2 font-mono text-[11px]">
                {runFeedback.details}
              </pre>
            )}
          </div>
        ) : (
          <div className="absolute bottom-4 left-1/2 flex h-28 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 items-center justify-center gap-2 rounded-xl border border-dashed border-neutral-300 bg-white px-4 text-center shadow-sm">
            <p className="text-xs text-neutral-500">
              Run the simulation to enable playback, seeking, and the
              event timeline.
            </p>
          </div>
        )
      ) : state === SimulationState.Edit ? (
      <section
        aria-label="Configuration blocks"
        className={`absolute bottom-4 left-1/2 flex w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-neutral-300 bg-white/95 shadow-sm ${
          paletteTab === "schedule"
            ? "h-[clamp(16rem,44vh,24rem)]"
            : "h-28 max-sm:h-auto max-sm:min-h-28"
        }`}
      >
        <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-1 border-b border-neutral-200 px-4">
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-pressed={paletteTab === "blocks"}
              onClick={() => setPaletteTab("blocks")}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                paletteTab === "blocks"
                  ? "bg-neutral-100 text-neutral-900"
                  : "text-neutral-500 hover:bg-neutral-50"
              }`}
            >
              Block palette
            </button>
            <button
              type="button"
              aria-pressed={paletteTab === "parts"}
              onClick={() => setPaletteTab("parts")}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                paletteTab === "parts"
                  ? "bg-neutral-100 text-neutral-900"
                  : "text-neutral-500 hover:bg-neutral-50"
              }`}
            >
              Parts ({partTemplates.length})
            </button>
            <button
              type="button"
              aria-pressed={paletteTab === "schedule"}
              onClick={() => setPaletteTab("schedule")}
              className={`shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs font-semibold ${
                paletteTab === "schedule"
                  ? "bg-neutral-100 text-neutral-900"
                  : "text-neutral-500 hover:bg-neutral-50"
              }`}
            >
              Schedule
            </button>
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {paletteTab !== "schedule" && (
              <button
                type="button"
                disabled={state !== SimulationState.Edit}
                onClick={() =>
                  paletteTab === "blocks"
                    ? openAddTemplate()
                    : openNewPartDialog()
                }
                className="shrink-0 whitespace-nowrap rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Plus aria-hidden="true" className="mr-1 inline" size={13} />
                {paletteTab === "blocks" ? "Add block type" : "Add part"}
              </button>
            )}
            {paletteTab === "blocks" && (
              <PartEditor
                blocks={model.blocks}
                partTemplates={partTemplates}
                createdPart={createdPart}
                editable={state === SimulationState.Edit}
                inspectedBlockId={inspectedBlock?.id ?? null}
                onSave={handlePartsChange}
                onCreatePart={openNewPartDialog}
              />
            )}
          </div>
        </div>
        <div
          className={
            paletteTab === "schedule"
              ? "flex min-h-0 flex-1 flex-col overflow-hidden px-4 py-2"
              : "flex min-h-0 flex-1 items-center gap-2 overflow-x-auto px-4"
          }
        >
          {paletteTab === "schedule" && (
            <SchedulePanel
              model={model}
              onChange={commitSchedule}
              onDraftErrorsChange={handleScheduleDraftErrors}
              onSelectBlock={handleSelectBlock}
              estimate={estimate}
            />
          )}
          {paletteTab === "blocks" &&
            (["source", "assembler", "buffer", "destination"] as const).map(
            (type) => {
              const label = {
                source: "Source",
                assembler: "Assembler",
                buffer: "Buffer",
                destination: "Destination",
              }[type];
              return (
                <button
                  key={type}
                  type="button"
                  disabled={state !== SimulationState.Edit}
                  aria-pressed={placementTemplateId === `default:${type}`}
                  onClick={() =>
                    setPlacementTemplateId((current) =>
                      current === `default:${type}`
                        ? null
                        : `default:${type}`,
                    )
                  }
                  style={{
                    borderColor: BLOCK_TYPE_COLORS[type].border,
                    backgroundColor: BLOCK_TYPE_COLORS[type].background,
                    color: BLOCK_TYPE_COLORS[type].foreground,
                  }}
                  className={`shrink-0 rounded-lg border px-3 py-2 text-xs font-semibold transition-shadow hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                    placementTemplateId === `default:${type}`
                      ? "ring-2 ring-indigo-500 ring-offset-1"
                      : ""
                  }`}
                >
                  + {label}
                </button>
              );
            },
          )}
          {paletteTab === "blocks" && templates.map((template) => {
            const type = getBlockType(template.config);
            const renaming =
              renamingTemplate?.kind === "block" &&
              renamingTemplate.id === template.id;
            return (
              <div
                key={template.id}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-1.5 py-1"
              >
                {renaming ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void commitRenameTemplate(
                        "block",
                        template.id,
                        renamingTemplate.name,
                      );
                    }}
                    className="flex items-center gap-1"
                  >
                    <input
                      autoFocus
                      aria-label={`Rename block type ${template.config.name}`}
                      value={renamingTemplate.name}
                      onChange={(event) =>
                        setRenamingTemplate({
                          kind: "block",
                          id: template.id,
                          name: event.currentTarget.value,
                        })
                      }
                      className="h-7 w-32 rounded-md border border-[var(--sim-panel-border)] px-1.5 text-xs text-[var(--sim-text-primary)]"
                    />
                    <button
                      type="submit"
                      className="rounded px-1.5 py-1 text-[10px] font-semibold text-[var(--sim-accent-text)] hover:bg-[var(--sim-surface-hover)]"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenamingTemplate(null);
                        setTemplateError(null);
                      }}
                      className="rounded px-1.5 py-1 text-[10px] text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                    >
                      Cancel
                    </button>
                    {templateError && (
                      <span
                        role="alert"
                        className="max-w-40 truncate text-[10px] text-[var(--sim-status-error-text)]"
                      >
                        {templateError}
                      </span>
                    )}
                  </form>
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={state !== SimulationState.Edit}
                      aria-pressed={placementTemplateId === template.id}
                      onClick={() =>
                        setPlacementTemplateId((current) =>
                          current === template.id ? null : template.id,
                        )
                      }
                      style={{
                        borderColor: BLOCK_TYPE_COLORS[type].border,
                        backgroundColor: BLOCK_TYPE_COLORS[type].background,
                        color: BLOCK_TYPE_COLORS[type].foreground,
                      }}
                      className={`rounded-md border px-2.5 py-1.5 text-xs font-semibold transition-shadow hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                        placementTemplateId === template.id
                          ? "ring-2 ring-[var(--sim-accent)] ring-offset-1"
                          : ""
                      }`}
                    >
                      + {template.config.name}
                    </button>
                    <button
                      type="button"
                      aria-label={`Rename block type ${template.config.name}`}
                      disabled={state !== SimulationState.Edit}
                      onClick={() => {
                        setRenamingTemplate({
                          kind: "block",
                          id: template.id,
                          name: template.config.name,
                        });
                        setTemplateError(null);
                      }}
                      className="rounded p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)] disabled:opacity-50"
                    >
                      <Pencil aria-hidden="true" size={12} />
                    </button>
                    {pendingTemplateDelete?.kind === "block" &&
                    pendingTemplateDelete.id === template.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void confirmDeleteTemplate()}
                          className="rounded bg-[var(--sim-status-error-bg)] px-1.5 py-1 text-[10px] font-semibold text-[var(--sim-status-error-text)]"
                        >
                          Delete?
                        </button>
                        <button
                          type="button"
                          aria-label="Cancel block type deletion"
                          onClick={() => setPendingTemplateDelete(null)}
                          className="rounded p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                        >
                          <X aria-hidden="true" size={12} />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        aria-label={`Delete block type ${template.config.name}`}
                        disabled={state !== SimulationState.Edit}
                        onClick={() =>
                          setPendingTemplateDelete({
                            kind: "block",
                            id: template.id,
                          })
                        }
                        className="rounded p-1 text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)] disabled:opacity-50"
                      >
                        <Trash2 aria-hidden="true" size={12} />
                      </button>
                    )}
                  </>
                )}
              </div>
            );
          })}
          {paletteTab === "blocks" && placementTemplateId && (
            <button
              type="button"
              onClick={() => setPlacementTemplateId(null)}
              className="shrink-0 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800"
            >
              Cancel (Esc)
            </button>
          )}
          {paletteTab === "parts" && partTemplates.length === 0 && (
            <p className="text-xs text-neutral-500">
              No saved parts yet. Add a part to make it available in block configurations.
            </p>
          )}
          {paletteTab === "parts" &&
            partTemplates.map((template) => {
              const renaming =
                renamingTemplate?.kind === "part" &&
                renamingTemplate.id === template.id;
              return (
                <div
                  key={template.id}
                  className="flex shrink-0 items-center gap-2 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 py-1"
                >
                  {renaming ? (
                    <form
                      onSubmit={(event) => {
                        event.preventDefault();
                        void commitRenameTemplate(
                          "part",
                          template.id,
                          renamingTemplate.name,
                        );
                      }}
                      className="flex items-center gap-1"
                    >
                      <input
                        autoFocus
                        aria-label={`Rename part template ${template.name}`}
                        value={renamingTemplate.name}
                        onChange={(event) =>
                          setRenamingTemplate({
                            kind: "part",
                            id: template.id,
                            name: event.currentTarget.value,
                          })
                        }
                        className="h-7 w-32 rounded-md border border-[var(--sim-panel-border)] px-1.5 text-xs text-[var(--sim-text-primary)]"
                      />
                      <button
                        type="submit"
                        className="rounded px-1.5 py-1 text-[10px] font-semibold text-[var(--sim-accent-text)] hover:bg-[var(--sim-surface-hover)]"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingTemplate(null);
                          setTemplateError(null);
                        }}
                        className="rounded px-1.5 py-1 text-[10px] text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                      >
                        Cancel
                      </button>
                      {templateError && (
                        <span
                          role="alert"
                          className="max-w-40 truncate text-[10px] text-[var(--sim-status-error-text)]"
                        >
                          {templateError}
                        </span>
                      )}
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={
                          state !== SimulationState.Edit || !inspectedBlock
                        }
                        title={
                          inspectedBlock
                            ? `Apply to ${inspectedBlock.config.name} (replaces the ${PART_TYPE_LABELS[template.part.type]} part)`
                            : "Select a block first to apply this part"
                        }
                        onClick={() => handleApplyPartTemplate(template)}
                        className="rounded px-1.5 py-1 text-xs font-semibold text-[var(--sim-text-primary)] hover:bg-[var(--sim-surface-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {template.name}
                      </button>
                      <span className="text-xs text-neutral-500">
                        {PART_TYPE_LABELS[template.part.type]}
                      </span>
                      <button
                        type="button"
                        aria-label={`Rename part template ${template.name}`}
                        disabled={state !== SimulationState.Edit}
                        onClick={() => {
                          setRenamingTemplate({
                            kind: "part",
                            id: template.id,
                            name: template.name,
                          });
                          setTemplateError(null);
                        }}
                        className="rounded p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)] disabled:opacity-50"
                      >
                        <Pencil aria-hidden="true" size={12} />
                      </button>
                      {pendingTemplateDelete?.kind === "part" &&
                      pendingTemplateDelete.id === template.id ? (
                        <>
                          <button
                            type="button"
                            onClick={() => void confirmDeleteTemplate()}
                            className="rounded bg-[var(--sim-status-error-bg)] px-1.5 py-1 text-[10px] font-semibold text-[var(--sim-status-error-text)]"
                          >
                            Delete?
                          </button>
                          <button
                            type="button"
                            aria-label="Cancel part template deletion"
                            onClick={() => setPendingTemplateDelete(null)}
                            className="rounded p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)]"
                          >
                            <X aria-hidden="true" size={12} />
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          aria-label={`Delete part template ${template.name}`}
                          disabled={state !== SimulationState.Edit}
                          onClick={() =>
                            setPendingTemplateDelete({
                              kind: "part",
                              id: template.id,
                            })
                          }
                          className="rounded p-1 text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)] disabled:opacity-50"
                        >
                          <Trash2 aria-hidden="true" size={12} />
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          {paletteTab === "blocks" && model.blocks.length > 0 && (
            <span className="ml-auto shrink-0 text-xs text-neutral-400">
              {model.blocks.length} placed
            </span>
          )}
        </div>
      </section>
      ) : null}
      <NewPartDialog
        open={newPartDialogOpen}
        onClose={() => setNewPartDialogOpen(false)}
        onSave={saveNewPart}
      />
      <dialog
        ref={addTemplateDialogRef}
        aria-labelledby="add-block-type-title"
        onClose={() => setAddTemplateError("")}
        className="fixed inset-0 m-auto w-[min(26rem,calc(100%-2rem))] rounded-xl border border-neutral-200 bg-white p-0 text-neutral-900 shadow-2xl backdrop:bg-neutral-950/40"
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void addTemplate();
          }}
        >
          <header className="flex items-start justify-between border-b border-neutral-100 px-5 py-4">
            <div>
              <h2 id="add-block-type-title" className="text-base font-semibold">
                Add block type
              </h2>
              <p className="mt-1 text-sm text-neutral-500">
                Create a reusable type for the block palette.
              </p>
            </div>
            <button
              type="button"
              aria-label="Close add block type dialog"
              onClick={() => addTemplateDialogRef.current?.close()}
              className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100"
            >
              <X aria-hidden="true" size={16} />
            </button>
          </header>
          <div className="space-y-4 px-5 py-4">
            <label className="block text-xs font-medium text-neutral-700">
              Name
              <input
                autoFocus
                value={newTemplateName}
                onChange={(event) => setNewTemplateName(event.currentTarget.value)}
                placeholder="e.g. Ore smelter"
                className="mt-1.5 block h-10 w-full rounded-md border border-neutral-200 px-3 text-sm font-normal text-neutral-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
              />
            </label>
            <label className="block text-xs font-medium text-neutral-700">
              Function
              <select
                value={newTemplateType}
                onChange={(event) => {
                  if (isBlockType(event.currentTarget.value)) {
                    setNewTemplateType(event.currentTarget.value);
                  }
                }}
                className="mt-1.5 block h-10 w-full rounded-md border border-neutral-200 bg-white px-3 text-sm font-normal text-neutral-900"
              >
                <option value="source">Source — produces materials</option>
                <option value="assembler">Assembler — transforms materials</option>
                <option value="buffer">Buffer — stores materials</option>
                <option value="destination">Destination — consumes products</option>
              </select>
            </label>
            {addTemplateError && (
              <p role="alert" className="text-sm text-red-700">
                {addTemplateError}
              </p>
            )}
          </div>
          <footer className="flex justify-end gap-2 border-t border-neutral-100 px-5 py-3">
            <button
              type="button"
              onClick={() => addTemplateDialogRef.current?.close()}
              className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
            >
              Add to palette
            </button>
          </footer>
        </form>
      </dialog>
      <dialog
        ref={settingsDialogRef}
        aria-labelledby="editor-settings-title"
        className="fixed inset-0 m-auto max-h-[min(85vh,40rem)] w-[min(32rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-neutral-200 bg-white p-0 text-neutral-900 shadow-2xl backdrop:bg-neutral-950/40"
      >
        <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-5 py-4">
          <div>
            <h2 id="editor-settings-title" className="text-base font-semibold">
              Editor settings
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Preferences are saved in this browser.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            onClick={() => settingsDialogRef.current?.close()}
            className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="space-y-4 px-5 py-4">
          <label className="flex items-start gap-3 text-sm text-neutral-800">
            <input
              type="checkbox"
              checked={settings.darkMode}
              onChange={(event) =>
                updateSettings({
                  ...settings,
                  darkMode: event.currentTarget.checked,
                })
              }
              className="mt-0.5 h-4 w-4 accent-indigo-600"
            />
            <span>
              <span className="block font-medium">Dark mode</span>
              <span className="mt-0.5 block text-xs text-neutral-500">
                Use a darker color scheme for the factory editor.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm text-neutral-800">
            <input
              type="checkbox"
              checked={settings.verifyDesignOnSave}
              onChange={(event) =>
                updateSettings({
                  ...settings,
                  verifyDesignOnSave: event.currentTarget.checked,
                })
              }
              className="mt-0.5 h-4 w-4 accent-indigo-600"
            />
            <span>
              <span className="block font-medium">Verify design on save</span>
              <span className="mt-0.5 block text-xs text-neutral-500">
                Run the CLI material-flow verifier before saving. Invalid designs
                are not saved.
              </span>
            </span>
          </label>
          <label className="flex items-start gap-3 text-sm text-neutral-800">
            <input
              type="checkbox"
              checked={settings.confirmBeforeLoadSample}
              onChange={(event) =>
                updateSettings({
                  ...settings,
                  confirmBeforeLoadSample: event.currentTarget.checked,
                })
              }
              className="mt-0.5 h-4 w-4 accent-indigo-600"
            />
            <span>
              <span className="block font-medium">
                Confirm before loading the sample line
              </span>
              <span className="mt-0.5 block text-xs text-neutral-500">
                Prevent accidentally replacing the current grid.
              </span>
            </span>
          </label>
          <label className="block text-sm font-medium text-neutral-800">
            Default playback speed
            <select
              value={settings.defaultPlaybackSpeed}
              onChange={(event) => {
                const speed = Number(event.currentTarget.value);
                if (isPlaybackSpeed(speed)) {
                  updateSettings({
                    ...settings,
                    defaultPlaybackSpeed: speed,
                  });
                }
              }}
              className="mt-1.5 block h-9 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-sm"
            >
              {PLAYBACK_SPEEDS.map((speed) => (
                <option key={speed} value={speed}>
                  {speed}x
                </option>
              ))}
            </select>
          </label>
        </div>
        <footer className="flex justify-end border-t border-neutral-100 px-5 py-3">
          <button
            type="button"
            onClick={() => settingsDialogRef.current?.close()}
            className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Done
          </button>
        </footer>
      </dialog>
      <dialog
        ref={shortcutsDialogRef}
        aria-labelledby="keyboard-shortcuts-title"
        onClose={() => setShortcutsOpen(false)}
        className="fixed inset-0 m-auto max-h-[min(85vh,42rem)] w-[min(36rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] p-0 text-[var(--sim-text-primary)] shadow-2xl backdrop:bg-[var(--sim-overlay-bg)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--sim-panel-border-soft)] px-5 py-4">
          <div>
            <h2
              id="keyboard-shortcuts-title"
              className="text-base font-semibold"
            >
              Keyboard shortcuts
            </h2>
            <p className="mt-1 text-sm text-[var(--sim-text-muted)]">
              Every surface is usable without a mouse. Shortcuts are ignored
              while typing in a field.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close keyboard shortcuts"
            onClick={() => shortcutsDialogRef.current?.close()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="space-y-5 px-5 py-4">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
                {group.title}
              </h3>
              <div className="mt-2 space-y-2">
                {group.items.map((item, itemIndex) => (
                  <div
                    key={`${group.title}-${itemIndex}`}
                    className="flex items-start justify-between gap-3 text-sm"
                  >
                    <p className="min-w-0 flex-1 text-[var(--sim-text-secondary)]">
                      {item.description}
                    </p>
                    <span className="flex shrink-0 flex-wrap justify-end gap-1">
                      {item.keys.map((key, keyIndex) => (
                        <kbd
                          key={`${key}-${keyIndex}`}
                          className="rounded border border-[var(--sim-panel-border)] bg-[var(--sim-surface-bg)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--sim-text-primary)]"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </dialog>
      {sampleLoadPending && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-[1px]">
          <div
            ref={sampleConfirmRef}
            tabIndex={-1}
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="load-sample-confirm-title"
            aria-describedby="load-sample-confirm-description"
            className="w-full max-w-sm rounded-xl border border-neutral-200 bg-white p-5 shadow-xl outline-none"
          >
            <h2 id="load-sample-confirm-title" className="text-base font-semibold">
              Load sample line?
            </h2>
            <p id="load-sample-confirm-description" className="mt-2 text-sm text-neutral-600">
              This replaces the blocks and connections currently on the grid.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setSampleLoadPending(false)}
                className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={loadDemoFactory}
                className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
              >
                Replace grid
              </button>
            </div>
          </div>
        </div>
      )}
      <SimulationModeControl
        state={state}
        busy={runPending}
        toolbar={
          <>
            {state === SimulationState.Edit && (
              <>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                disabled={state !== SimulationState.Edit}
                onClick={requestLoadSample}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-indigo-200 bg-white px-2.5 text-xs font-medium text-indigo-700 hover:bg-indigo-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FlaskConical aria-hidden="true" size={14} />
                <span>Load sample</span>
              </button>
              <button
                type="button"
                title="Save design (Ctrl+S)"
                onClick={() => void saveDesign()}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
              >
                <Save aria-hidden="true" size={14} />
                <span>Save</span>
              </button>
              <div className="flex shrink-0 items-center">
                <button
                  type="button"
                  disabled={!canUndo}
                  aria-label="Undo"
                  title="Undo (Ctrl+Z)"
                  onClick={handleUndo}
                  className="inline-flex h-9 items-center justify-center rounded-l-lg border border-neutral-200 bg-white px-2 text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Undo2 aria-hidden="true" size={14} />
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  aria-label="Redo"
                  title="Redo (Ctrl+Shift+Z or Ctrl+Y)"
                  onClick={handleRedo}
                  className="-ml-px inline-flex h-9 items-center justify-center rounded-r-lg border border-neutral-200 bg-white px-2 text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Redo2 aria-hidden="true" size={14} />
                </button>
              </div>
              <button
                type="button"
                title="Export design (schematic + schedule) as factory-design.json"
                onClick={handleExportSchematic}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
              >
                <Download aria-hidden="true" size={14} />
                <span>Export JSON</span>
              </button>
              <label className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg border border-neutral-200 bg-white px-2.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50">
                <Upload aria-hidden="true" size={14} />
                <span>Import JSON</span>
                <input
                  ref={importInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    if (file) {
                      void handleImportFile(file);
                    }
                  }}
                />
              </label>
              {confirmClear ? (
                <>
                  <button
                    type="button"
                    aria-label="Confirm clearing every block and connection"
                    onClick={clearGrid}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg bg-red-600 px-2.5 text-xs font-medium text-white hover:bg-red-700"
                  >
                    <Trash2 aria-hidden="true" size={14} />
                    <span>Confirm clear</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg border border-neutral-200 bg-white px-2.5 text-xs text-neutral-700 hover:bg-neutral-50"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={
                    state !== SimulationState.Edit || model.blocks.length === 0
                  }
                  onClick={() => setConfirmClear(true)}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-red-200 bg-white px-2.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <Trash2 aria-hidden="true" size={14} />
                  <span>Clear grid</span>
                </button>
              )}
            </div>
                <span className="mx-1 h-6 w-px shrink-0 bg-neutral-200" />
              </>
            )}
            <button
              type="button"
              aria-label={
                settings.darkMode ? "Switch to light mode" : "Switch to dark mode"
              }
              title={
                settings.darkMode ? "Switch to light mode" : "Switch to dark mode"
              }
              onClick={() =>
                updateSettings({ ...settings, darkMode: !settings.darkMode })
              }
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"
            >
              {settings.darkMode ? (
                <Sun aria-hidden="true" size={15} />
              ) : (
                <Moon aria-hidden="true" size={15} />
              )}
            </button>
            <button
              type="button"
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts"
              onClick={() => {
                setShortcutsOpen(true);
                shortcutsDialogRef.current?.showModal();
              }}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"
            >
              <Keyboard aria-hidden="true" size={15} />
            </button>
            <button
              type="button"
              aria-label="Settings"
              title="Settings"
              onClick={() => settingsDialogRef.current?.showModal()}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50"
            >
              <Settings2 aria-hidden="true" size={15} />
            </button>
          </>
        }
        onStateChange={handleModeChange}
      />
      {loadingMessage && !runPending && (
        <div
          role="status"
          aria-live="polite"
          className="absolute inset-0 z-50 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-[1px]"
        >
          <div className="flex items-center gap-3 rounded-xl border border-neutral-200 bg-white px-5 py-4 text-sm font-medium text-neutral-800 shadow-xl">
            <span
              aria-hidden="true"
              className="h-5 w-5 animate-spin rounded-full border-2 border-neutral-200 border-t-indigo-600"
            />
            <span>{loadingMessage}</span>
          </div>
        </div>
      )}
    </SimulationFrame>
  );
}
