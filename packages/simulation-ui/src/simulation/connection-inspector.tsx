import {
  Activity,
  ArrowLeftRight,
  ArrowDown,
  Cable,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { SimulationBlock } from "@orbit/sim-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

export interface ConnectionInspectorProps {
  fromBlock: SimulationBlock;
  toBlock: SimulationBlock;
  blocks: SimulationBlock[];
  delayTicks: number;
  editable: boolean;
  onDelayChange(delayTicks: number): void;
  /**
   * Rewires one endpoint through the sim-view wire-endpoint operation.
   * Returns null on success or a visible rejection reason (unknown block,
   * self-link, duplicate pair); the editor records history for successes.
   */
  onEndpointChange(endpoints: { from?: string; to?: string }): string | null;
  onClose(): void;
  onDelete(): void;
  onReverse(): void;
  onSelectBlock(blockId: string): void;
}

export function ConnectionInspector({
  fromBlock,
  toBlock,
  blocks,
  delayTicks,
  editable,
  onDelayChange,
  onEndpointChange,
  onClose,
  onDelete,
  onReverse,
  onSelectBlock,
}: ConnectionInspectorProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [endpointError, setEndpointError] = useState<string | null>(null);

  // A successful rewire or an undo changes the endpoint props; drop the
  // previous rejection message so it cannot look like the new pair failed.
  useEffect(() => {
    setEndpointError(null);
  }, [fromBlock.id, toBlock.id]);

  return (
    <aside
      aria-label="Connection inspector"
      className="flex h-full max-h-[600px] w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-lg"
    >
      <header className="flex shrink-0 items-start justify-between border-b border-neutral-100 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-700">
            <Cable aria-hidden="true" size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-neutral-900">
              Connection inspector
            </h2>
            <p className="text-xs text-neutral-500">Directed connection</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close connection inspector"
          className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
        >
          <X aria-hidden="true" size={16} />
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <section aria-labelledby="connection-direction-heading" className="p-4">
          <h3
            id="connection-direction-heading"
            className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500"
          >
            <Activity aria-hidden="true" size={14} />
            Direction
          </h3>
          <div className="flex min-w-0 flex-col gap-2 rounded-lg bg-neutral-50 p-3">
            <div className="min-w-0">
              <p className="text-xs text-neutral-500">From</p>
              <button
                type="button"
                title={fromBlock.config.name}
                onClick={() => onSelectBlock(fromBlock.id)}
                className="block w-full min-w-0 truncate text-left text-sm font-medium text-neutral-900 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                {fromBlock.config.name}
              </button>
              <p className="text-xs text-neutral-500">
                Position {fromBlock.column + 1}, {fromBlock.row + 1}
              </p>
            </div>
            <div
              aria-hidden="true"
              className="flex items-center gap-2 text-neutral-400"
            >
              <span className="h-px flex-1 bg-neutral-200" />
              <ArrowDown size={14} strokeWidth={2} />
              <span className="h-px flex-1 bg-neutral-200" />
            </div>
            <div className="min-w-0">
              <p className="text-xs text-neutral-500">To</p>
              <button
                type="button"
                title={toBlock.config.name}
                onClick={() => onSelectBlock(toBlock.id)}
                className="block w-full min-w-0 truncate text-left text-sm font-medium text-neutral-900 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
              >
                {toBlock.config.name}
              </button>
              <p className="text-xs text-neutral-500">
                Position {toBlock.column + 1}, {toBlock.row + 1}
              </p>
            </div>
          </div>
          {editable && (
            <div className="mt-3 grid gap-2">
              <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                From block
                <select
                  aria-label="Connection source block"
                  value={fromBlock.id}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    if (next !== fromBlock.id) {
                      setEndpointError(onEndpointChange({ from: next }));
                    }
                  }}
                  className="mt-1 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                >
                  {blocks.map((block) => (
                    <option key={block.id} value={block.id}>
                      {block.config.name} ({block.id})
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
                To block
                <select
                  aria-label="Connection target block"
                  value={toBlock.id}
                  onChange={(event) => {
                    const next = event.currentTarget.value;
                    if (next !== toBlock.id) {
                      setEndpointError(onEndpointChange({ to: next }));
                    }
                  }}
                  className="mt-1 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)]"
                >
                  {blocks.map((block) => (
                    <option key={block.id} value={block.id}>
                      {block.config.name} ({block.id})
                    </option>
                  ))}
                </select>
              </label>
              {endpointError && (
                <p
                  role="alert"
                  className="text-xs text-[var(--sim-status-error-text)]"
                >
                  {endpointError}
                </p>
              )}
            </div>
          )}
          {editable ? (
          <label className="mt-4 block text-xs font-medium text-neutral-700">
            Transport delay (ticks)
            <input
              type="number"
              min="1"
              step="1"
              value={delayTicks}
              disabled={!editable}
              onChange={(event) => {
                const value = Number(event.currentTarget.value);
                if (Number.isSafeInteger(value) && value >= 1) {
                  onDelayChange(value);
                }
              }}
              className="mt-1.5 block h-9 w-full rounded-md border border-neutral-200 px-2.5 text-sm text-neutral-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-neutral-50 disabled:text-neutral-500"
            />
            <span className="mt-1 block font-normal text-neutral-500">
              Items take this many simulation ticks to reach the next block.
            </span>
          </label>
          ) : (
            <p className="mt-4 text-xs text-neutral-500">
              Transport delay: {delayTicks}{" "}
              {delayTicks === 1 ? "tick" : "ticks"}.
            </p>
          )}
        </section>
      </div>

      {editable && (
        <footer className="mt-auto flex min-h-14 shrink-0 items-center justify-end gap-2 border-t border-neutral-100 px-4 py-2">
          {confirmDelete ? (
            <div
              role="group"
              aria-label="Confirm connection deletion"
              className="flex w-full items-center justify-between gap-2"
            >
              <p className="text-xs leading-relaxed text-neutral-500">
                Delete this connection?
              </p>
              <div className="flex shrink-0 gap-1">
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="rounded-md px-2.5 py-1.5 text-xs font-medium text-neutral-600 hover:bg-neutral-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={onDelete}
                  className="rounded-md bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                >
                  Delete
                </button>
              </div>
            </div>
          ) : (
            <>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="Reverse connection direction"
                    onClick={onReverse}
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-neutral-500 transition-colors hover:border-neutral-200 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  >
                    <ArrowLeftRight aria-hidden="true" size={16} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">
                  Reverse connection direction
                </TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label="Delete connection"
                    onClick={() => setConfirmDelete(true)}
                    className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-neutral-500 transition-colors hover:border-red-100 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
                  >
                    <Trash2 aria-hidden="true" size={16} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="left">Delete connection</TooltipContent>
              </Tooltip>
            </>
          )}
        </footer>
      )}
    </aside>
  );
}
