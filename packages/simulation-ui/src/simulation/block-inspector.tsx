import { useEffect, useState } from "react";
import {
  Activity,
  BookmarkPlus,
  Box,
  Copy,
  Move,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import type {
  BlockType,
  FactoryPartType,
  SimulationBlock,
  SimulationBlockConfig,
} from "@orbit/sim-view";
import { createFactoryPart } from "@orbit/sim-view";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";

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
  editable: boolean;
  moveMode: boolean;
  onChange?(updates: Partial<SimulationBlockConfig>): void;
  onClose(): void;
  onDelete(): void;
  onSelectBlock(blockId: string): void;
  onSelectWire(wireId: string): void;
  onMoveModeChange(enabled: boolean): void;
  onCopy(): void;
  onSaveTemplate(): void;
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
  editable,
  moveMode,
  onChange,
  onClose,
  onDelete,
  onSelectBlock,
  onSelectWire,
  onMoveModeChange,
  onCopy,
  onSaveTemplate,
}: BlockInspectorProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const selectedType: BlockType | "custom" =
    !block || block.config.parts.length !== 1
      ? "custom"
      : block.config.parts[0].type === "processor"
        ? "assembler"
        : block.config.parts[0].type === "sink"
          ? "destination"
          : block.config.parts[0].type;

  function changeBlockType(type: BlockType | "custom") {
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
  }, [block?.id]);

  return (
    <aside
      aria-label="Inspector"
      className="flex h-full max-h-[600px] w-72 shrink-0 flex-col overflow-hidden rounded-xl border border-neutral-200 bg-white shadow-lg"
    >
      <header className="flex shrink-0 items-start justify-between border-b border-neutral-100 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-neutral-100 text-neutral-700">
            <Box aria-hidden="true" size={18} />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-neutral-900">
              {block?.config.name ?? "Inspector"}
            </h2>
            <p className="text-xs text-neutral-500">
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
            className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900"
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
                className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500"
              >
                <Activity aria-hidden="true" size={14} />
                Statistics
              </h3>
              <dl className="grid grid-cols-2 gap-2">
                <div className="min-w-0 rounded-lg bg-neutral-50 p-3">
                  <dt className="truncate text-xs text-neutral-500">
                    Position
                  </dt>
                  <dd className="mt-1 truncate font-mono text-sm text-neutral-900">
                    {block.column + 1}, {block.row + 1}
                  </dd>
                </div>
                <div className="min-w-0 rounded-lg bg-neutral-50 p-3">
                  <dt className="truncate text-xs text-neutral-500">Blocks</dt>
                  <dd className="mt-1 truncate font-mono text-sm text-neutral-900">
                    {totalBlocks}
                  </dd>
                </div>
                <div className="col-span-2 flex min-w-0 items-center justify-between gap-2 rounded-lg bg-neutral-50 px-3 py-2.5">
                  <dt className="truncate text-xs text-neutral-500">
                    Connections
                  </dt>
                  <dd className="font-mono text-sm text-neutral-900">
                    {connectedConnections.length}
                  </dd>
                </div>
              </dl>
              {connectedConnections.length > 0 && (
                <ul
                  aria-label="Connected blocks and connections"
                  className="mt-3 space-y-1.5 text-xs"
                >
                  {connectedConnections.map((connection) => (
                    <li
                      key={connection.wireId}
                      className="min-w-0 rounded-lg border border-neutral-100 px-3 py-2"
                    >
                      <button
                        type="button"
                        title={connection.connectedBlockName}
                        onClick={() =>
                          onSelectBlock(connection.connectedBlockId)
                        }
                        className="block w-full min-w-0 truncate text-left font-medium text-neutral-800 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                      >
                        {connection.connectedBlockName}
                      </button>
                      <button
                        type="button"
                        title={`${connection.fromName} → ${connection.toName}`}
                        onClick={() => onSelectWire(connection.wireId)}
                        className="mt-0.5 block w-full min-w-0 truncate text-left text-neutral-500 underline decoration-neutral-300 underline-offset-2 hover:text-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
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
              className="border-t border-neutral-100 p-4"
            >
              <h3
                id="block-configuration-heading"
                className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-neutral-500"
              >
                <Settings2 aria-hidden="true" size={14} />
                Configuration
              </h3>
              <label className="mb-3 block text-xs font-medium text-neutral-700">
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
                  className="mt-1.5 block h-9 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-sm text-neutral-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-neutral-50 disabled:text-neutral-500"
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
              <label className="mb-3 block text-xs font-medium text-neutral-700">
                Name
                <input
                  type="text"
                  value={block.config.name}
                  disabled={!editable}
                  onChange={(event) => onChange?.({ name: event.target.value })}
                  className="mt-1.5 block h-9 w-full rounded-md border border-neutral-200 px-2.5 text-sm font-normal text-neutral-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-neutral-50 disabled:text-neutral-500"
                />
              </label>
              <label className="mb-4 block text-xs font-medium text-neutral-700">
                Capacity per minute
                <input
                  type="number"
                  min="0"
                  value={block.config.capacityPerMinute}
                  disabled={!editable}
                  onChange={(event) => {
                    const value = Number(event.target.value);
                    if (Number.isFinite(value) && value >= 0) {
                      onChange?.({ capacityPerMinute: value });
                    }
                  }}
                  className="mt-1.5 block h-9 w-full rounded-md border border-neutral-200 px-2.5 text-sm font-normal text-neutral-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-neutral-50 disabled:text-neutral-500"
                />
              </label>
              <label className="flex cursor-pointer items-center justify-between gap-3 text-sm text-neutral-700">
                <span>Enabled</span>
                <input
                  type="checkbox"
                  checked={block.config.enabled}
                  disabled={!editable}
                  onChange={(event) =>
                    onChange?.({ enabled: event.target.checked })
                  }
                  className="h-4 w-4 accent-indigo-600 disabled:cursor-not-allowed"
                />
              </label>
            </section>
            )}
          </div>
          {editable && (
            <footer className="mt-auto flex min-h-14 shrink-0 items-center justify-end gap-2 border-t border-neutral-100 px-4 py-2">
              {!(editable && confirmDelete) && (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="Copy block"
                        onClick={onCopy}
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-neutral-500 transition-colors hover:border-neutral-200 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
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
                          className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-neutral-500 transition-colors hover:border-neutral-200 hover:bg-neutral-50 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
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
                  <p className="text-xs leading-relaxed text-neutral-500">
                    Delete block and its wires?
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
              ) : editable ? (
                <>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={moveMode ? "Cancel move" : "Move block"}
                        aria-pressed={moveMode}
                        onClick={() => onMoveModeChange(!moveMode)}
                        className={`flex h-9 w-9 items-center justify-center rounded-lg border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                          moveMode
                            ? "border-indigo-200 bg-indigo-50 text-indigo-700"
                            : "border-transparent text-neutral-500 hover:border-neutral-200 hover:bg-neutral-50 hover:text-neutral-900"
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
                        className="flex h-9 w-9 items-center justify-center rounded-lg border border-transparent text-neutral-500 transition-colors hover:border-red-100 hover:bg-red-50 hover:text-red-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600"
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
          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-neutral-100 text-neutral-500">
            <Box aria-hidden="true" size={18} />
          </div>
          <p className="text-sm font-medium text-neutral-700">
            Select an item to inspect
          </p>
          <p className="mt-1 text-xs leading-relaxed text-neutral-500">
            Click a block or wire to inspect it.
          </p>
        </div>
      )}
    </aside>
  );
}
