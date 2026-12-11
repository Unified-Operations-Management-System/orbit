"use client";

import { useEffect, useRef, useState } from "react";
import {
  createFactoryPart,
  FACTORY_PART_TYPES,
  isFactoryPartValid,
  type FactoryPart,
  type FactoryPartType,
  type PartTemplate,
  type SimulationBlock,
} from "@orbit/sim-view";
import { Plus, Settings2, X } from "lucide-react";

const PART_LABELS: Record<FactoryPartType, string> = {
  source: "Source",
  processor: "Processor",
  buffer: "Buffer",
  sink: "Sink",
};

const PART_DESCRIPTIONS: Record<FactoryPartType, string> = {
  source: "Spawns items on a repeating cycle.",
  processor: "Transforms input items into output items.",
  buffer: "Stores items up to a configured capacity.",
  sink: "Consumes finished items from the production line.",
};

export interface PartEditorProps {
  blocks: SimulationBlock[];
  partTemplates: PartTemplate[];
  createdPart: PartTemplate | null;
  editable: boolean;
  inspectedBlockId?: string | null;
  onSave(blockId: string, parts: FactoryPart[]): void;
  onCreatePart(blockId: string): void;
}

export interface PartFieldsProps {
  part: FactoryPart;
  onChange(part: FactoryPart): void;
  disabled?: boolean;
}

/**
 * Shared part form. Used by the new-part dialog and by the block
 * inspector's assigned-parts editor, so in-place edits and template
 * creation validate through the same fields.
 */
export function PartFields({
  part,
  onChange,
  disabled = false,
}: PartFieldsProps) {
  const textField = (
    label: string,
    value: string,
    update: (value: string) => FactoryPart,
  ) => (
    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
      {label}
      <input
        type="text"
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(update(event.currentTarget.value))}
        className="mt-1 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
      />
    </label>
  );
  const numberField = (
    label: string,
    value: number,
    update: (value: number) => FactoryPart,
    min = 1,
    max?: number,
  ) => (
    <label className="block text-xs font-medium text-[var(--sim-text-secondary)]">
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step="1"
        value={value}
        disabled={disabled}
        onChange={(event) =>
          onChange(update(Number(event.currentTarget.value)))
        }
        className="mt-1 block h-9 w-full rounded-md border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] px-2.5 text-sm font-normal text-[var(--sim-text-primary)] outline-none focus:border-[var(--sim-accent)] focus:ring-2 focus:ring-[var(--sim-accent-ring)] disabled:bg-[var(--sim-surface-bg)] disabled:text-[var(--sim-text-muted)]"
      />
    </label>
  );

  switch (part.type) {
    case "source":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          {textField("Item to spawn", part.item, (item) => ({ ...part, item }))}
          {numberField("Quantity per cycle", part.quantityPerCycle, (quantityPerCycle) => ({ ...part, quantityPerCycle }))}
          {numberField("Cycle interval (ticks)", part.intervalTicks, (intervalTicks) => ({ ...part, intervalTicks }))}
        </div>
      );
    case "processor":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {textField("Input item", part.inputItem, (inputItem) => ({ ...part, inputItem }))}
          {textField("Output item", part.outputItem, (outputItem) => ({ ...part, outputItem }))}
          {numberField("Processing time (ticks)", part.processingTicks, (processingTicks) => ({ ...part, processingTicks }))}
          {numberField("Scrap (%)", part.scrapPercent, (scrapPercent) => ({ ...part, scrapPercent }), 0, 100)}
        </div>
      );
    case "buffer":
      return (
        <div className="grid gap-3 sm:grid-cols-3">
          {textField("Stored item", part.item, (item) => ({ ...part, item }))}
          {numberField("Capacity", part.capacity, (capacity) => ({
            ...part,
            capacity,
            initialStock: Math.min(part.initialStock, capacity),
          }))}
          {numberField("Initial stock", part.initialStock, (initialStock) => ({ ...part, initialStock }), 0, part.capacity)}
        </div>
      );
    case "sink":
      return (
        <div className="grid gap-3 sm:grid-cols-2">
          {textField("Item to consume", part.item, (item) => ({ ...part, item }))}
          {numberField("Quantity per cycle", part.quantityPerCycle, (quantityPerCycle) => ({ ...part, quantityPerCycle }))}
        </div>
      );
  }
}

export function PartEditor({
  blocks,
  partTemplates,
  createdPart,
  editable,
  inspectedBlockId,
  onSave,
  onCreatePart,
}: PartEditorProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [selectedBlockId, setSelectedBlockId] = useState(
    inspectedBlockId ?? blocks[0]?.id ?? "",
  );
  const [parts, setParts] = useState<FactoryPart[]>([]);
  const [selectedTemplateIds, setSelectedTemplateIds] = useState<
    Partial<Record<FactoryPartType, string>>
  >({});
  const [error, setError] = useState<string | null>(null);
  const selectedBlock = blocks.find((block) => block.id === selectedBlockId);

  // Follow the currently inspected block; fall back to the first block only
  // when the inspected block is gone (or nothing is inspected). Only react
  // to inspected-id *changes* so choosing another block inside the dialog
  // is not immediately overridden.
  const lastInspectedBlockId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const nextInspectedId = inspectedBlockId ?? null;
    if (nextInspectedId !== lastInspectedBlockId.current) {
      lastInspectedBlockId.current = nextInspectedId;
      if (
        nextInspectedId &&
        blocks.some((block) => block.id === nextInspectedId)
      ) {
        setSelectedBlockId(nextInspectedId);
        return;
      }
    }
    if (!blocks.some((block) => block.id === selectedBlockId)) {
      setSelectedBlockId(
        nextInspectedId &&
          blocks.some((block) => block.id === nextInspectedId)
          ? nextInspectedId
          : (blocks[0]?.id ?? ""),
      );
    }
  }, [blocks, inspectedBlockId, selectedBlockId]);

  useEffect(() => {
    setParts(selectedBlock?.config.parts ?? []);
    setError(null);
  }, [selectedBlock]);

  useEffect(() => {
    if (!createdPart) {
      return;
    }
    setParts((current) => [
      ...current.filter((part) => part.type !== createdPart.part.type),
      createdPart.part,
    ]);
    setSelectedTemplateIds((current) => ({
      ...current,
      [createdPart.part.type]: createdPart.id,
    }));
  }, [createdPart]);

  function openEditor() {
    if (selectedBlock) {
      setParts(selectedBlock.config.parts);
    }
    setError(null);
    dialogRef.current?.showModal();
  }

  function togglePart(template: PartTemplate, checked: boolean) {
    if (checked) {
      setSelectedTemplateIds((current) => ({
        ...current,
        [template.part.type]: template.id,
      }));
    }
    setParts((current) => {
      if (!checked) {
        return current.filter((part) => part.type !== template.part.type);
      }
      return [
        ...current.filter((part) => part.type !== template.part.type),
        template.part,
      ];
    });
    setError(null);
  }

  function selectPart(type: FactoryPartType, templateId: string) {
    const template = partTemplates.find((item) => item.id === templateId);
    if (!template || template.part.type !== type) {
      return;
    }
    setSelectedTemplateIds((current) => ({
      ...current,
      [type]: template.id,
    }));
    setParts((current) =>
      current.map((part) => (part.type === type ? template.part : part)),
    );
    setError(null);
  }

  function removePart(type: FactoryPartType) {
    setParts((current) => current.filter((part) => part.type !== type));
    setError(null);
  }

  function save() {
    if (!selectedBlock) {
      setError("Select a block before adding parts.");
      return;
    }
    if (parts.some((part) => !isFactoryPartValid(part))) {
      setError("Choose valid saved part configurations.");
      return;
    }
    onSave(selectedBlock.id, parts);
    dialogRef.current?.close();
  }

  return (
    <>
      <button
        type="button"
        disabled={!editable || blocks.length === 0}
        onClick={openEditor}
        className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-neutral-200 bg-white px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Settings2 aria-hidden="true" size={14} />
        Part editor
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby="part-editor-title"
        onClose={() => setError(null)}
        className="fixed inset-0 m-auto max-h-[min(85vh,48rem)] w-[min(48rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-neutral-200 bg-white p-0 text-neutral-900 shadow-2xl backdrop:bg-neutral-950/40"
      >
        <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-5 py-4">
          <div>
            <h2 id="part-editor-title" className="text-base font-semibold">
              Part editor
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Assign saved part configurations to a block.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close part editor"
            onClick={() => dialogRef.current?.close()}
            className="flex h-8 w-8 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>

        <div className="max-h-[calc(min(85vh,48rem)-9rem)] space-y-4 overflow-y-auto px-5 py-4">
          <label className="block text-xs font-medium text-neutral-700">
            Block
            <select
              aria-label="Part editor block"
              value={selectedBlockId}
              onChange={(event) => setSelectedBlockId(event.currentTarget.value)}
              className="mt-1 block h-9 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-sm font-normal text-neutral-900"
            >
              {blocks.map((block) => (
                <option key={block.id} value={block.id}>
                  {block.config.name}
                </option>
              ))}
            </select>
          </label>

          <fieldset className="space-y-3">
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-neutral-500">
              Functional parts
            </legend>
            {FACTORY_PART_TYPES.map((type) => {
              const savedParts = partTemplates.filter(
                (template) => template.part.type === type,
              );
              const selectedPart = parts.find((part) => part.type === type);
              const selectedTemplate =
                savedParts.find(
                  (template) =>
                    template.id === selectedTemplateIds[type] &&
                    JSON.stringify(template.part) ===
                      JSON.stringify(selectedPart),
                ) ??
                savedParts.find(
                  (template) =>
                    JSON.stringify(template.part) ===
                    JSON.stringify(selectedPart),
                ) ?? savedParts[0];
              return (
                <section
                  key={type}
                  className="rounded-lg border border-neutral-200 p-3"
                >
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      checked={Boolean(selectedPart)}
                      disabled={!editable || savedParts.length === 0}
                      onChange={(event) =>
                        selectedTemplate &&
                        togglePart(selectedTemplate, event.currentTarget.checked)
                      }
                      className="mt-0.5 h-4 w-4 accent-indigo-600"
                    />
                    <div className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-neutral-800">
                        {PART_LABELS[type]}
                      </span>
                      <span className="mt-0.5 block text-xs text-neutral-500">
                        {PART_DESCRIPTIONS[type]}
                      </span>
                      {savedParts.length > 0 ? (
                        <select
                          aria-label={`${PART_LABELS[type]} saved configuration`}
                          value={selectedTemplate?.id ?? ""}
                          disabled={!editable}
                          onChange={(event) =>
                            selectPart(type, event.currentTarget.value)
                          }
                          className="mt-2 block h-9 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-sm text-neutral-900 disabled:bg-neutral-50"
                        >
                          {savedParts.map((template) => (
                            <option key={template.id} value={template.id}>
                              {template.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <p className="mt-2 text-xs text-neutral-500">
                          No saved {PART_LABELS[type].toLowerCase()} parts yet.
                        </p>
                      )}
                    </div>
                    {selectedPart && (
                      <button
                        type="button"
                        aria-label={`Remove ${PART_LABELS[type]} part`}
                        disabled={!editable}
                        onClick={() => removePart(type)}
                        className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100 disabled:opacity-50"
                      >
                        <X aria-hidden="true" size={14} />
                      </button>
                    )}
                  </div>
                </section>
                );
              })}
            <button
              type="button"
              disabled={!editable || !selectedBlock}
              onClick={() => selectedBlock && onCreatePart(selectedBlock.id)}
              className="inline-flex items-center gap-1.5 rounded-md border border-dashed border-neutral-300 px-3 py-2 text-xs font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Plus aria-hidden="true" size={14} />
              New part
            </button>
          </fieldset>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
        </div>

        <footer className="flex justify-end gap-2 border-t border-neutral-100 px-5 py-3">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Save parts
          </button>
        </footer>
      </dialog>
    </>
  );
}

export interface NewPartDialogProps {
  open: boolean;
  onClose(): void;
  onSave(name: string, part: FactoryPart): void;
}

export function NewPartDialog({
  open,
  onClose,
  onSave,
}: NewPartDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [part, setPart] = useState<FactoryPart>(createFactoryPart("source"));
  const [error, setError] = useState("");

  function isFactoryPartType(value: string): value is FactoryPartType {
    return FACTORY_PART_TYPES.some((type) => type === value);
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setName("");
      setPart(createFactoryPart("source"));
      setError("");
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function save() {
    if (!name.trim()) {
      setError("Enter a name for this saved part.");
      return;
    }
    if (!isFactoryPartValid(part)) {
      setError("Complete the part settings with valid values.");
      return;
    }
    onSave(name.trim(), part);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="new-part-title"
      onClose={onClose}
      className="fixed inset-0 m-auto max-h-[min(85vh,48rem)] w-[min(40rem,calc(100%-2rem))] overflow-hidden rounded-xl border border-neutral-200 bg-white p-0 text-neutral-900 shadow-2xl backdrop:bg-neutral-950/40"
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <header className="flex items-start justify-between border-b border-neutral-100 px-5 py-4">
          <div>
            <h2 id="new-part-title" className="text-base font-semibold">
              Add saved part
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Configure a reusable part for the palette and block editor.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close new part dialog"
            onClick={() => dialogRef.current?.close()}
            className="rounded-md p-1 text-neutral-500 hover:bg-neutral-100"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </header>
        <div className="max-h-[calc(min(85vh,48rem)-9rem)] space-y-4 overflow-y-auto px-5 py-4">
          <label className="block text-xs font-medium text-neutral-700">
            Part name
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
              placeholder="e.g. Steel plate recipe"
              className="mt-1 block h-9 w-full rounded-md border border-neutral-200 px-2.5 text-sm font-normal text-neutral-900"
            />
          </label>
          <label className="block text-xs font-medium text-neutral-700">
            Part function
            <select
              aria-label="Part function"
              value={part.type}
              onChange={(event) => {
                const type = event.currentTarget.value;
                if (isFactoryPartType(type)) {
                  setPart(createFactoryPart(type));
                }
              }}
              className="mt-1 block h-9 w-full rounded-md border border-neutral-200 bg-white px-2.5 text-sm font-normal text-neutral-900"
            >
              {FACTORY_PART_TYPES.map((type) => (
                <option key={type} value={type}>
                  {PART_LABELS[type]}
                </option>
              ))}
            </select>
          </label>
          <PartFields part={part} onChange={setPart} />
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
        </div>
        <footer className="flex justify-end gap-2 border-t border-neutral-100 px-5 py-3">
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className="rounded-md border border-neutral-200 px-3 py-2 text-sm text-neutral-700 hover:bg-neutral-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700"
          >
            Save part
          </button>
        </footer>
      </form>
    </dialog>
  );
}
