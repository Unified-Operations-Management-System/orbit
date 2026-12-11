import { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BookmarkPlus,
  Box,
  Copy,
  Move,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import {
  GRID_CELLS_PER_AXIS,
  type BlockDailyState,
  type BlockType,
  type FactoryPart,
  type FactoryPartType,
  type ScheduleCalendar,
  type ScheduleCalendarWindow,
  type SimulationBlock,
  type SimulationBlockConfig,
} from "@orbit/sim-view";
import {
  STATUS_PRESENTATION,
  createFactoryPart,
  getScheduleErrors,
  partTypeForBlockKind,
} from "@orbit/sim-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { PartFields } from "./part-editor";

const PART_TYPE_NAMES: Record<FactoryPartType, string> = {
  source: "Source",
  processor: "Processor",
  buffer: "Buffer",
  sink: "Sink",
};

const BLOCK_KIND_NAMES: Record<BlockType, string> = {
  source: "Source",
  assembler: "Assembler",
  buffer: "Buffer",
  destination: "Destination",
};

export interface InspectedConnection {
  wireId: string;
  connectedBlockId: string;
  connectedBlockName: string;
  fromName: string;
  toName: string;
}

export interface BlockInspectorProps {
  block: SimulationBlock | null;
  blockNumber: number | null;
  totalBlocks: number;
  connectedConnections: InspectedConnection[];
  /**
   * Daily snapshot state for the inspected block at the current playback
   * day. Absent/null (demo streams, edit mode) shows static stats only.
   */
  dailyState?: BlockDailyState | null;
  editable: boolean;
  moveMode: boolean;
  onChange?(updates: Partial<SimulationBlockConfig>): void;
  /**
   * Returns null when the rename succeeded, or a visible rejection reason
   * (blank/duplicate id) when it did not. Wires and calendars cascade in
   * the model operation behind this callback.
   */
  onRenameBlock?(nextId: string): string | null;
  /** Returns a rejection reason for an occupied/out-of-grid cell. */
  onPositionChange?(position: { column: number; row: number }): string | null;
  /** Applies an in-place part edit; null on success, reason on rejection. */
  onPartApply?(part: FactoryPart): string | null;
  onPartRemove?(type: FactoryPartType): void;
  /** Switches machine kind; null on success, reason on rejection. */
  onKindChange?(kind: BlockType | "custom"): string | null;
  onClose(): void;
  onDelete(): void;
  onSelectBlock(blockId: string): void;
  onSelectWire(wireId: string): void;
  onMoveModeChange(enabled: boolean): void;
  onCopy(): void;
  onSaveTemplate(): void;
  calendar?: ScheduleCalendar | null;
  onCalendarChange?(calendar: ScheduleCalendar | null): void;
}

interface EditablePartProps {
  part: FactoryPart;
  editable: boolean;
  onApply(part: FactoryPart): string | null;
  onRemove(type: FactoryPartType): void;
}

/**
 * Local draft around the shared PartFields form: invalid intermediate
 * input stays visible with a rejection reason while the model keeps the
 * last valid part. Valid edits apply immediately through the model op.
 */
function EditablePart({
  part,
  editable,
  onApply,
  onRemove,
}: EditablePartProps) {
  const [draft, setDraft] = useState<FactoryPart>(part);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setDraft(part);
    setError(null);
  }, [part]);

  function apply(next: FactoryPart) {
    setDraft(next);
    setError(onApply(next));
  }

  return (
    <section className="rounded-lg border border-[var(--sim-panel-border)] p-3">
      <header className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-[var(--sim-text-primary)]">
          {PART_TYPE_NAMES[part.type]}
        </span>
        <button
          type="button"
          aria-label={`Remove ${PART_TYPE_NAMES[part.type]} part`}
          disabled={!editable}
          onClick={() => onRemove(part.type)}
          className="rounded px-1.5 py-0.5 text-xs font-medium text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)] disabled:opacity-50"
        >
          Remove
        </button>
      </header>
      <PartFields part={draft} onChange={apply} disabled={!editable} />
      {error && (
        <p
          role="alert"
          className="mt-2 text-xs leading-relaxed text-[var(--sim-status-error-text)]"
        >
          {error}
        </p>
      )}
    </section>
  );
}

function isBlockType(value: string): value is BlockType | "custom" {
  return (
    value === "custom" ||
    value === "source" ||
    value === "assembler" ||
    value === "buffer" ||
    value === "destination"
  );
}

export function BlockInspector({
  block,
  blockNumber,
  totalBlocks,
  connectedConnections,
  dailyState,
  editable,
  moveMode,
  onChange,
  onRenameBlock,
  onPositionChange,
  onPartApply,
  onPartRemove,
  onKindChange,
  onClose,
  onDelete,
  onSelectBlock,
  onSelectWire,
  onMoveModeChange,
  onCopy,
  onSaveTemplate,
  calendar,
  onCalendarChange,
}: BlockInspectorProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newPeriodDays, setNewPeriodDays] = useState(7);
  const [periodDraft, setPeriodDraft] = useState("7");
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState(block?.config.name ?? "");
  const [nameError, setNameError] = useState<string | null>(null);
  const [capacityDraft, setCapacityDraft] = useState(
    block ? String(block.config.capacityPerMinute) : "",
  );
  const [capacityError, setCapacityError] = useState<string | null>(null);
  const [idDraft, setIdDraft] = useState(block?.id ?? "");
  const [idError, setIdError] = useState<string | null>(null);
  const [columnDraft, setColumnDraft] = useState(
    block ? String(block.column) : "",
  );
  const [rowDraft, setRowDraft] = useState(block ? String(block.row) : "");
  const [positionError, setPositionError] = useState<string | null>(null);
  const [kindChoice, setKindChoice] = useState<BlockType | "custom" | null>(
    null,
  );
  const [kindError, setKindError] = useState<string | null>(null);

  const derivedType: BlockType | "custom" =
    !block || block.config.parts.length !== 1
      ? "custom"
      : block.config.parts[0].type === "processor"
        ? "assembler"
        : block.config.parts[0].type === "sink"
          ? "destination"
          : block.config.parts[0].type;
  const selectedType = kindChoice ?? derivedType;
  const kindPartType =
    selectedType === "custom" ? null : partTypeForBlockKind(selectedType);
  const incompatibleParts =
    block && kindPartType
      ? block.config.parts.filter((part) => part.type !== kindPartType)
      : [];

  function changeBlockType(type: BlockType | "custom") {
    setKindChoice(type);
    if (onKindChange) {
      setKindError(onKindChange(type));
      return;
    }
    // Fallback for hosts that have not adopted the kind-switch operation.
    if (type === "custom") {
      onChange?.({ parts: [] });
      return;
    }
    const partType: FactoryPartType =
      type === "assembler"
        ? "processor"
        : type === "destination"
          ? "sink"
          : type;
    onChange?.({ parts: [createFactoryPart(partType)] });
  }

  useEffect(() => {
    setConfirmDelete(false);
    setNewPeriodDays(7);
    setNameError(null);
    setCapacityError(null);
    setIdError(null);
    setPositionError(null);
    setKindError(null);
    setKindChoice(null);
    setPeriodError(null);
  }, [block?.id]);

  useEffect(() => {
    setPeriodDraft(
      calendar ? String(calendar.periodDays) : String(newPeriodDays),
    );
  }, [block?.id, calendar?.periodDays, newPeriodDays]);

  // Keep drafts in step with external changes (undo, template apply) while
  // still letting an invalid draft remain visible until the user fixes it.
  useEffect(() => {
    setNameDraft(block?.config.name ?? "");
  }, [block?.id, block?.config.name]);
  useEffect(() => {
    setCapacityDraft(
      block ? String(block.config.capacityPerMinute) : "",
    );
  }, [block?.id, block?.config.capacityPerMinute]);
  useEffect(() => {
    setIdDraft(block?.id ?? "");
  }, [block?.id]);
  useEffect(() => {
    setColumnDraft(block ? String(block.column) : "");
    setRowDraft(block ? String(block.row) : "");
  }, [block?.id, block?.column, block?.row]);

  function commitName() {
    if (!block) {
      return;
    }
    const next = nameDraft.trim();
    if (next.length === 0) {
      setNameError("Block name cannot be blank; the last valid name is kept.");
      return;
    }
    setNameError(null);
    if (next !== block.config.name) {
      onChange?.({ name: next });
    }
  }

  function commitCapacity() {
    if (!block) {
      return;
    }
    const raw = capacityDraft.trim();
    const value = Number(raw);
    if (raw.length === 0 || !Number.isFinite(value) || value < 0) {
      setCapacityError(
        "Capacity must be a number of 0 or more; the last valid value is kept.",
      );
      return;
    }
    setCapacityError(null);
    if (value !== block.config.capacityPerMinute) {
      onChange?.({ capacityPerMinute: value });
    }
  }

  function commitId() {
    if (!block) {
      return;
    }
    const next = idDraft.trim();
    if (next.length === 0) {
      setIdError("Block id cannot be blank; the last valid id is kept.");
      return;
    }
    if (next === block.id) {
      setIdError(null);
      return;
    }
    setIdError(onRenameBlock?.(next) ?? null);
  }

  function commitPosition() {
    if (!block) {
      return;
    }
    const column = Number(columnDraft);
    const row = Number(rowDraft);
    if (
      columnDraft.trim().length === 0 ||
      rowDraft.trim().length === 0 ||
      !Number.isInteger(column) ||
      !Number.isInteger(row) ||
      column < 0 ||
      column >= GRID_CELLS_PER_AXIS ||
      row < 0 ||
      row >= GRID_CELLS_PER_AXIS
    ) {
      setPositionError(
        `Column and row must be whole numbers between 0 and ${GRID_CELLS_PER_AXIS - 1}.`,
      );
      return;
    }
    setPositionError(
      onPositionChange?.({ column, row }) ?? null,
    );
  }

  const resourceStatus = dailyState?.resource?.status;
  const resourcePresentation = resourceStatus
    ? STATUS_PRESENTATION[resourceStatus]
    : null;
  const resourceStatusColor = !resourceStatus
    ? undefined
    : resourceStatus === "busy"
      ? "var(--sim-status-busy)"
      : resourceStatus === "down"
        ? "var(--sim-status-down)"
        : resourceStatus === "off_shift"
          ? "var(--sim-status-off-shift)"
          : "var(--sim-status-idle)";

  const calendarErrors =
    calendar && block
      ? getScheduleErrors(
          { orders: [], calendars: [calendar] },
          [block.id],
        )
      : [];
  const calendarError =
    calendarErrors.length > 0
      ? `Working days are invalid: ${Array.from(
          new Set(calendarErrors.map((error) => error.message)),
        ).join(" ")} Fix these values before saving or running.`
      : null;

  /**
   * Period edits stay text-backed and only commit a whole number >= 1.
   * Lowering the period below an existing window's end is still committed
   * so the validator can explain the mismatch inline (the sim-view
   * validator remains the single source of truth).
   */
  function commitPeriod(raw: string) {
    setPeriodDraft(raw);
    const text = raw.trim();
    if (text.length === 0) {
      setPeriodError(null);
      return;
    }
    const value = Number(text);
    if (!/^-?\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1) {
      setPeriodError(
        "Period days must be a whole number of at least 1; the last valid period is kept.",
      );
      return;
    }
    setPeriodError(null);
    if (calendar) {
      if (calendar.periodDays !== value) {
        onCalendarChange?.({ ...calendar, periodDays: value });
      }
    } else {
      setNewPeriodDays(value);
    }
  }

  function commitWindows(windows: ScheduleCalendarWindow[]) {
    if (!block) {
      return;
    }
    if (windows.length === 0) {
      onCalendarChange?.(null);
      return;
    }
    onCalendarChange?.({
      blockId: block.id,
      periodDays: calendar?.periodDays ?? newPeriodDays,
      windows,
    });
  }

  function updateWindow(
    index: number,
    patch: Partial<ScheduleCalendarWindow>,
  ) {
    commitWindows(
      (calendar?.windows ?? []).map((window, windowIndex) =>
        windowIndex === index ? { ...window, ...patch } : window,
      ),
    );
  }

  return (
    <aside
      aria-label="Inspector"
      className="flex h-full max-h-[600px] w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] shadow-lg"
    >
      <header className="flex shrink-0 items-start justify-between border-b border-[var(--sim-panel-border-soft)] px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--sim-surface-hover)] text-[var(--sim-text-secondary)]">
            <Box aria-hidden="true" size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-[var(--sim-text-primary)]">
              {block?.config.name ?? "Inspector"}
            </h2>
            <p className="text-xs text-[var(--sim-text-muted)]">
              {blockNumber === null
                ? totalBlocks === 0
                  ? "Empty grid"
                  : `${totalBlocks} ${totalBlocks === 1 ? "block" : "blocks"}`
                : `Block ${blockNumber}`}
            </p>
          </div>
        </div>
        {block && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close block inspector"
            className="rounded-md p-1 text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-text-primary)]"
          >
            <X aria-hidden="true" size={16} />
          </button>
        )}
      </header>

      {block ? (
        <>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <section aria-labelledby="block-statistics-heading" className="p-4">
              <h3
                id="block-statistics-heading"
                className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]"
              >
                <Activity aria-hidden="true" size={14} />
                Statistics
              </h3>
              <dl className="grid grid-cols-2 gap-2">
                <div className="min-w-0 rounded-lg bg-[var(--sim-surface-bg)] p-3">
                  <dt className="truncate text-xs text-[var(--sim-text-muted)]">
                    Position
                  </dt>
                  <dd className="mt-1 truncate font-mono text-sm text-[var(--sim-text-primary)]">
                    {block.column + 1}, {block.row + 1}
                  </dd>
                </div>
                <div className="min-w-0 rounded-lg bg-[var(--sim-surface-bg)] p-3">
                  <dt className="truncate text-xs text-[var(--sim-text-muted)]">Blocks</dt>
                  <dd className="mt-1 truncate font-mono text-sm text-[var(--sim-text-primary)]">
                    {totalBlocks}
                  </dd>
                </div>
                <div className="col-span-2 flex min-w-0 items-center justify-between gap-2 rounded-lg bg-[var(--sim-surface-bg)] px-3 py-2.5">
                  <dt className="truncate text-xs text-[var(--sim-text-muted)]">
                    Connections
                  </dt>
                  <dd className="font-mono text-sm text-[var(--sim-text-primary)]">
                    {connectedConnections.length}
                  </dd>
                </div>
              </dl>
              {dailyState &&
                (dailyState.buffers.length > 0 ||
                  dailyState.resources.length > 0 ||
                  dailyState.jobs.length > 0) && (
                  <div
                    aria-label="Daily state"
                    className="mt-3 rounded-lg bg-[var(--sim-surface-bg)] p-3"
                  >
                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
                      Day state
                    </h4>
                    <dl className="space-y-2 text-xs">
                      {dailyState.buffers.map((buffer) => {
                        const bufferPart = block.config.parts.find(
                          (
                            part,
                          ): part is Extract<FactoryPart, { type: "buffer" }> =>
                            part.type === "buffer",
                        );
                        return (
                          <div
                            key={`${buffer.buffer}|${buffer.item}`}
                            className="flex items-center justify-between gap-2"
                          >
                            <dt className="min-w-0 truncate text-[var(--sim-text-muted)]">
                              {buffer.buffer}: {buffer.item}
                            </dt>
                            <dd className="shrink-0 font-mono text-sm text-[var(--sim-text-primary)]">
                              {buffer.quantity}
                              {bufferPart
                                ? ` / ${bufferPart.capacity}`
                                : ""}
                            </dd>
                          </div>
                        );
                      })}
                      {dailyState.resource && (
                        <div className="flex items-center justify-between gap-2">
                          <dt className="truncate text-[var(--sim-text-muted)]">
                            Resource status
                          </dt>
                          <dd
                            aria-label={`Resource status: ${resourcePresentation?.label ?? dailyState.resource.status.replace(/_/g, " ")}`}
                            className="flex shrink-0 items-center gap-1 font-mono text-sm text-[var(--sim-text-primary)]"
                          >
                            <span
                              aria-hidden="true"
                              style={{ color: resourceStatusColor }}
                            >
                              {resourcePresentation?.glyph}
                            </span>
                            <span>{resourcePresentation?.label}</span>
                          </dd>
                        </div>
                      )}
                      {(dailyState.resource || dailyState.jobs.length > 0) && (
                        <div className="flex items-center justify-between gap-2">
                          <dt className="truncate text-[var(--sim-text-muted)]">
                            Current job
                          </dt>
                          <dd className="min-w-0 truncate font-mono text-sm text-[var(--sim-text-primary)]">
                            {dailyState.currentJob ??
                              (dailyState.jobs.length > 0
                                ? dailyState.jobs
                                    .map((job) => job.job)
                                    .join(", ")
                                : "—")}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>
                )}
              {connectedConnections.length > 0 && (
                <ul
                  aria-label="Connected blocks and connections"
                  className="mt-3 space-y-1.5 text-xs"
                >
                  {connectedConnections.map((connection) => (
                    <li
                      key={connection.wireId}
                      className="min-w-0 rounded-lg border border-[var(--sim-panel-border-soft)] px-3 py-2"
                    >
                      <button
                        type="button"
                        title={connection.connectedBlockName}
                        onClick={() =>
                          onSelectBlock(connection.connectedBlockId)
                        }
                        className="block w-full min-w-0 truncate text-left font-medium text-[var(--sim-text-secondary)] hover:text-[var(--sim-accent-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
                      >
                        {connection.connectedBlockName}
                      </button>
                      <button
                        type="button"
                        title={`${connection.fromName} → ${connection.toName}`}
                        onClick={() => onSelectWire(connection.wireId)}
                        className="mt-0.5 block w-full min-w-0 truncate text-left text-[var(--sim-text-muted)] underline decoration-[var(--sim-panel-border-strong)] underline-offset-2 hover:text-[var(--sim-accent-text)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
                      >
                        {connection.fromName} → {connection.toName}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            {editable && (
            <section
              aria-labelledby="block-configuration-heading"
              className="border-t border-[var(--sim-panel-border-soft)] p-4"
            >
              <h3
                id="block-configuration-heading"
                className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]"
              >
                <Settings2 aria-hidden="true" size={14} />
                Configuration
              </h3>
              <div className="mb-4 space-y-3 rounded-lg border border-[var(--sim-panel-border-soft)] p-3">
                <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                  Block ID
                  <input
                    aria-label="Block ID"
                    type="text"
                    value={idDraft}
                    disabled={!editable}
                    onChange={(event) => setIdDraft(event.currentTarget.value)}
                    onBlur={commitId}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitId();
                      }
                    }}
                    className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 font-mono text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                  />
                  {idError && (
                    <span
                      role="alert"
                      className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                    >
                      {idError}
                    </span>
                  )}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                    Column (0-{GRID_CELLS_PER_AXIS - 1})
                    <input
                      aria-label="Block column"
                      type="number"
                      min="0"
                      max={GRID_CELLS_PER_AXIS - 1}
                      step="1"
                      value={columnDraft}
                      disabled={!editable}
                      onChange={(event) =>
                        setColumnDraft(event.currentTarget.value)
                      }
                      onBlur={commitPosition}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitPosition();
                        }
                      }}
                      className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 font-mono text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                    />
                  </label>
                  <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                    Row (0-{GRID_CELLS_PER_AXIS - 1})
                    <input
                      aria-label="Block row"
                      type="number"
                      min="0"
                      max={GRID_CELLS_PER_AXIS - 1}
                      step="1"
                      value={rowDraft}
                      disabled={!editable}
                      onChange={(event) =>
                        setRowDraft(event.currentTarget.value)
                      }
                      onBlur={commitPosition}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          commitPosition();
                        }
                      }}
                      className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 font-mono text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                    />
                  </label>
                </div>
                {positionError && (
                  <p
                    role="alert"
                    className="text-xs leading-relaxed text-[var(--sim-status-error-text)]"
                  >
                    {positionError}
                  </p>
                )}
              </div>
              <label className="mb-3 block text-xs font-medium text-[var(--sim-text-secondary)]">
                Machine type
                <select
                  aria-label="Machine type"
                  value={selectedType}
                  disabled={!editable}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    if (isBlockType(value)) {
                      changeBlockType(value);
                    }
                  }}
                  className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 text-sm text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                >
                  <option value="custom">Custom / multi-part</option>
                  <option value="source">Source — produces materials</option>
                  <option value="assembler">
                    Assembler — transforms materials
                  </option>
                  <option value="buffer">Buffer — stores materials</option>
                  <option value="destination">
                    Destination — consumes products
                  </option>
                </select>
              </label>
              {kindError && (
                <p
                  role="alert"
                  className="mb-3 text-xs leading-relaxed text-[var(--sim-status-error-text)]"
                >
                  {kindError}
                </p>
              )}
              {block.config.parts.length > 1 && (
                <div className="mb-3 flex gap-2 rounded-lg bg-[var(--sim-status-warning-bg)] p-2.5 text-xs leading-relaxed text-[var(--sim-status-warning-text)]">
                  <AlertTriangle
                    aria-hidden="true"
                    className="mt-0.5 shrink-0"
                    size={14}
                  />
                  <p>
                    Multiple part types are kept:{" "}
                    {block.config.parts
                      .map((part) => PART_TYPE_NAMES[part.type])
                      .join(", ")}
                    . Nothing was discarded; remove any part that does not
                    belong to this machine below.
                  </p>
                </div>
              )}
              {kindChoice &&
                selectedType !== "custom" &&
                incompatibleParts.length > 0 && (
                  <p
                    role="status"
                    className="mb-3 rounded-lg bg-[var(--sim-status-warning-bg)] p-2.5 text-xs leading-relaxed text-[var(--sim-status-warning-text)]"
                  >
                    Kept parts that do not fit the{" "}
                    {BLOCK_KIND_NAMES[selectedType]} machine:{" "}
                    {incompatibleParts
                      .map((part) => PART_TYPE_NAMES[part.type])
                      .join(", ")}
                    . Remove them below if unintended.
                  </p>
                )}
              <label className="mb-3 block text-xs font-medium text-[var(--sim-text-secondary)]">
                Name
                <input
                  type="text"
                  value={nameDraft}
                  disabled={!editable}
                  onChange={(event) => setNameDraft(event.currentTarget.value)}
                  onBlur={commitName}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitName();
                    }
                  }}
                  className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                />
                {nameError && (
                  <span
                    role="alert"
                    className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                  >
                    {nameError}
                  </span>
                )}
              </label>
              <label className="mb-4 block text-xs font-medium text-[var(--sim-text-secondary)]">
                Capacity (units/day)
                <input
                  type="number"
                  min="0"
                  value={capacityDraft}
                  disabled={!editable}
                  onChange={(event) =>
                    setCapacityDraft(event.currentTarget.value)
                  }
                  onBlur={commitCapacity}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      commitCapacity();
                    }
                  }}
                  className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                />
                {capacityError && (
                  <span
                    role="alert"
                    className="mt-1 block font-normal text-[var(--sim-status-error-text)]"
                  >
                    {capacityError}
                  </span>
                )}
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3 text-sm text-[var(--sim-text-secondary)]">
                <span>Enabled</span>
                <input
                  type="checkbox"
                  checked={block.config.enabled}
                  disabled={!editable}
                  onChange={(event) =>
                    onChange?.({ enabled: event.target.checked })
                  }
                  className="h-4 w-4 accent-[var(--sim-accent)] disabled:cursor-not-allowed"
                />
              </label>
              <div className="mt-4 border-t border-[var(--sim-panel-border-soft)] pt-3">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
                  Assigned parts ({block.config.parts.length})
                </h4>
                <p className="mt-1 text-xs text-[var(--sim-text-muted)]">
                  Edit a part here to change only this block; no new saved part
                  template is created.
                </p>
                {block.config.parts.length === 0 ? (
                  <p className="mt-2 rounded-lg border border-dashed border-[var(--sim-panel-border)] p-2.5 text-xs text-[var(--sim-text-muted)]">
                    No parts assigned. Use the Part editor or apply a saved
                    part from the Parts palette.
                  </p>
                ) : (
                  <div className="mt-2 space-y-3">
                    {block.config.parts.map((part) => (
                      <EditablePart
                        key={`${block.id}:${part.type}`}
                        part={part}
                        editable={editable && Boolean(onPartApply)}
                        onApply={(nextPart) => onPartApply?.(nextPart) ?? null}
                        onRemove={(type) => onPartRemove?.(type)}
                      />
                    ))}
                  </div>
                )}
              </div>
              <div className="mt-4 border-t border-[var(--sim-panel-border-soft)] pt-3">
                <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--sim-text-muted)]">
                  Working days
                </h4>
                <p className="mt-1 text-xs text-[var(--sim-text-muted)]">
                  Calendar windows within each period when this block runs.
                  No calendar means it runs every day.
                </p>
                <label className="mt-3 block text-xs font-medium text-[var(--sim-text-secondary)]">
                  Period days
                  <input
                    aria-label="Calendar period days"
                    type="text"
                    inputMode="numeric"
                    value={periodDraft}
                    disabled={!editable}
                    onChange={(event) => commitPeriod(event.target.value)}
                    className="mt-1.5 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                  />
                </label>
                {periodError && (
                  <p
                    role="alert"
                    className="mt-1 text-xs text-[var(--sim-status-error-text)]"
                  >
                    {periodError}
                  </p>
                )}
                {(calendar?.windows ?? []).map((window, index) => (
                  <div
                    key={index}
                    className="mt-2 grid grid-cols-[1fr_1fr_auto] items-end gap-2"
                  >
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      Start day
                      <input
                        aria-label={`Window ${index + 1} start day`}
                        type="number"
                        min="0"
                        step="1"
                        value={window.startDay}
                        disabled={!editable}
                        onChange={(event) => {
                          const raw = event.target.value;
                          if (raw.trim().length === 0) {
                            return;
                          }
                          const value = Number(raw);
                          if (Number.isSafeInteger(value)) {
                            updateWindow(index, { startDay: value });
                          }
                        }}
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                      />
                    </label>
                    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                      End day
                      <input
                        aria-label={`Window ${index + 1} end day`}
                        type="number"
                        min="1"
                        step="1"
                        value={window.endDay}
                        disabled={!editable}
                        onChange={(event) => {
                          const raw = event.target.value;
                          if (raw.trim().length === 0) {
                            return;
                          }
                          const value = Number(raw);
                          if (Number.isSafeInteger(value)) {
                            updateWindow(index, { endDay: value });
                          }
                        }}
                        className="mt-1 block h-8 w-full rounded-md border border-[var(--sim-panel-border)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
                      />
                    </label>
                    <button
                      type="button"
                      aria-label={`Remove window ${index + 1}`}
                      disabled={!editable}
                      onClick={() =>
                        commitWindows(
                          (calendar?.windows ?? []).filter(
                            (_window, windowIndex) => windowIndex !== index,
                          ),
                        )
                      }
                      className="h-8 rounded-md px-2 text-xs font-medium text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)] disabled:opacity-50"
                    >
                      Remove
                    </button>
                  </div>
                ))}
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!editable}
                    onClick={() =>
                      commitWindows([
                        ...(calendar?.windows ?? []),
                        { startDay: 0, endDay: 1 },
                      ])
                    }
                    className="rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 py-1.5 text-xs font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)] disabled:opacity-50"
                  >
                    Add window
                  </button>
                  {calendar && (
                    <button
                      type="button"
                      disabled={!editable}
                      onClick={() => onCalendarChange?.(null)}
                      className="rounded-md px-2 py-1.5 text-xs font-medium text-[var(--sim-status-error-text)] hover:bg-[var(--sim-status-error-bg)] disabled:opacity-50"
                    >
                      Clear calendar
                    </button>
                  )}
                </div>
                {calendarError && (
                  <p role="alert" className="mt-2 text-xs text-[var(--sim-status-error-text)]">
                    {calendarError}
                  </p>
                )}
              </div>
            </section>
            )}
          </div>
          {editable && (
            <footer className="mt-auto flex min-h-14 shrink-0 items-center justify-end gap-2 border-t border-[var(--sim-panel-border-soft)] px-4 py-2">
              {!(editable && confirmDelete) && (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="Copy block"
                        onClick={onCopy}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-[var(--sim-text-muted)] transition-colors hover:border-[var(--sim-panel-border)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
                      >
                        <Copy aria-hidden="true" size={16} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="left">
                      Copy block (Ctrl+C)
                    </TooltipContent>
                  </Tooltip>
                  {editable && (
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label="Save block configuration"
                          onClick={onSaveTemplate}
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-[var(--sim-text-muted)] transition-colors hover:border-[var(--sim-panel-border)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
                        >
                          <BookmarkPlus aria-hidden="true" size={16} />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent side="left">
                        Save as reusable block
                      </TooltipContent>
                    </Tooltip>
                  )}
                </>
              )}
              {editable && confirmDelete ? (
                <div
                  role="group"
                  aria-label="Confirm block deletion"
                  className="flex w-full items-center justify-between gap-2"
                >
                  <p className="text-xs leading-relaxed text-[var(--sim-text-muted)]">
                    Delete block and its wires?
                  </p>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(false)}
                      className="rounded-md px-2.5 py-1.5 text-xs font-medium text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={onDelete}
                      className="rounded-md bg-[var(--sim-status-error)] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--sim-status-error-text)]"
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ) : editable ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={moveMode ? "Cancel move" : "Move block"}
                        aria-pressed={moveMode}
                        onClick={() => onMoveModeChange(!moveMode)}
                        className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)] ${
                          moveMode
                            ? "border-[var(--sim-accent)] bg-[var(--sim-accent-soft)] text-[var(--sim-accent-text)]"
                            : "border-transparent text-[var(--sim-text-muted)] hover:border-[var(--sim-panel-border)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)]"
                        }`}
                      >
                        <Move aria-hidden="true" size={16} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="left">
                      {moveMode
                        ? "Cancel move"
                        : "Move block to an empty grid cell"}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="Delete block"
                        onClick={() => setConfirmDelete(true)}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-[var(--sim-text-muted)] transition-colors hover:border-[var(--sim-status-error)] hover:bg-[var(--sim-status-error-bg)] hover:text-[var(--sim-status-error)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-status-error)]"
                      >
                        <Trash2 aria-hidden="true" size={16} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="left">Delete block</TooltipContent>
                  </Tooltip>
                </>
              ) : null}
            </footer>
          )}
        </>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--sim-surface-hover)] text-[var(--sim-text-muted)]">
            <Box aria-hidden="true" size={18} />
          </div>
          <p className="text-sm font-medium text-[var(--sim-text-secondary)]">
            Select an item to inspect
          </p>
          <p className="mt-1 text-xs leading-relaxed text-[var(--sim-text-muted)]">
            Click a block or wire to inspect it.
          </p>
        </div>
      )}
    </aside>
  );
}
