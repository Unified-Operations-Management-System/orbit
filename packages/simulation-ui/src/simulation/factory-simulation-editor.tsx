"use client";

import { useEffect, useRef, useState } from "react";
import {
  advancePlayback,
  BLOCK_TYPE_COLORS,
  connectBlocks,
  createBlockConfigForType,
  createDemoSimulationModel,
  createPlaybackState,
  createSimulationModel,
  createSchematic,
  getBlockType,
  deleteBlock,
  deleteWire,
  getPlaybackStartTime,
  parseSimulationRunResult,
  moveBlock,
  PLAYBACK_SPEEDS,
  parseEditorStorage,
  parseSchematicModel,
  placeBlock,
  restoreBlock,
  reverseWire,
  SimulationState,
  serializeEditorStorage,
  seekPlayback,
  setPlaybackPlaying,
  setPlaybackSpeed,
  updateBlockConfig,
  updateWireDelay,
  type BlockType,
  type FactoryPart,
  type BlockTemplate,
  type SimulationBlock,
  type SimulationPlaybackState,
  type SimulationWire,
  type GridPosition,
  type PartTemplate,
} from "@orbit/sim-view";
import {
  BlockInspector,
  type InspectedConnection,
} from "./block-inspector";
import { ConnectionInspector } from "./connection-inspector";
import { SimulationFrame } from "./simulation-frame";
import { SimulationRunBar } from "./simulation-run-bar";
import { SimulationGrid } from "./simulation-grid";
import { SimulationModeControl } from "./simulation-mode-control";
import { NewPartDialog, PartEditor } from "./part-editor";
import type { RunFeedback } from "./simulation-mode-control";
import {
  FlaskConical,
  Download,
  Moon,
  Plus,
  Save,
  Settings2,
  Sun,
  Trash2,
  Upload,
  X,
} from "lucide-react";

const EDITOR_STORAGE_KEY = "factory-core.editor.v1";
const EDITOR_SETTINGS_KEY = "factory-core.settings.v1";
const PART_TYPE_LABELS: Record<FactoryPart["type"], string> = {
  source: "Source",
  processor: "Processor",
  buffer: "Buffer",
  sink: "Sink",
};

interface EditorSettings {
  verifyDesignOnSave: boolean;
  confirmBeforeLoadSample: boolean;
  defaultPlaybackSpeed: number;
  darkMode: boolean;
}

const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  verifyDesignOnSave: true,
  confirmBeforeLoadSample: true,
  defaultPlaybackSpeed: 1,
  darkMode: false,
};

function isPlaybackSpeed(value: unknown): value is (typeof PLAYBACK_SPEEDS)[number] {
  return PLAYBACK_SPEEDS.some((speed) => speed === value);
}

const API_STARTUP_HINT =
  "Run pnpm dev:web from the repo root with SIM_BINARY pointing at services/sim/build/src/cli/factory_cli.";

function getApiBase(endpoint: string): string {
  try {
    return new URL(endpoint).origin;
  } catch {
    return "";
  }
}

function getHealthUrl(endpoint: string): string | undefined {
  const base = getApiBase(endpoint);
  if (base) {
    return `${base}/health`;
  }
  // Relative Orbit endpoints go through the /api rewrite; health lives at /api/health.
  if (endpoint.startsWith("/")) {
    return "/api/health";
  }
  return undefined;
}

function withApiHint(endpoint: string, detail: string): string {
  return `${detail} (endpoint: ${endpoint}). ${API_STARTUP_HINT}`;
}

function extractVerifyDetail(result: unknown, status: number): string {
  if (typeof result === "object" && result !== null) {
    // Orbit contract: 200 {valid:false, errors?: string[]}
    if (
      "valid" in result &&
      (result as { valid?: unknown }).valid === false &&
      "errors" in result &&
      Array.isArray((result as { errors?: unknown }).errors)
    ) {
      const messages = (
        (result as { errors: unknown }).errors as unknown[]
      ).filter((message): message is string => typeof message === "string");
      if (messages.length > 0) {
        return messages.join(" ");
      }
    }
    // Legacy factory: {errors: string[]} on 422
    if ("errors" in result && Array.isArray((result as { errors?: unknown }).errors)) {
      const messages = (
        (result as { errors: unknown }).errors as unknown[]
      ).filter((message): message is string => typeof message === "string");
      if (messages.length > 0) {
        return messages.join(" ");
      }
    }
    // Orbit Problem: {detail?: string, errors?: {message:string}[], title?: string}
    if ("detail" in result && typeof (result as { detail?: unknown }).detail === "string") {
      const problemErrors =
        "errors" in result && Array.isArray((result as { errors?: unknown }).errors)
          ? ((result as { errors: unknown }).errors as unknown[])
              .map((entry) =>
                typeof entry === "object" && entry !== null && "message" in entry
                  ? String((entry as { message?: unknown }).message)
                  : null,
              )
              .filter((message): message is string => !!message)
          : [];
      const detail = (result as { detail: string }).detail;
      return [...problemErrors, detail].join(" ").trim() || detail;
    }
    // Legacy factory: {error: string}
    if ("error" in result && typeof (result as { error?: unknown }).error === "string") {
      return (result as { error: string }).error;
    }
  }
  return `Design verification failed with status ${status}.`;
}

function extractRunError(result: unknown, status: number): string {
  if (typeof result === "object" && result !== null) {
    if ("detail" in result && typeof (result as { detail?: unknown }).detail === "string") {
      return (result as { detail: string }).detail;
    }
    if ("error" in result && typeof (result as { error?: unknown }).error === "string") {
      return (result as { error: string }).error;
    }
  }
  return `Run request failed with status ${status}.`;
}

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

type EditorUndoAction =
  | { type: "remove"; blockId: string }
  | {
      type: "restore";
      block: SimulationBlock;
      index: number;
      wires: SimulationWire[];
    }
  | { type: "remove-wire"; wireId: string }
  | { type: "restore-wire"; wire: SimulationWire; index: number };

export interface FactorySimulationEditorProps {
  runEndpoint?: string;
  verifyEndpoint?: string;
}

export function FactorySimulationEditor({
  runEndpoint = "/api/v1/runs",
  verifyEndpoint = "/api/v1/verify",
}: FactorySimulationEditorProps) {
  const [state, setState] = useState(SimulationState.Edit);
  const [model, setModel] = useState(createSimulationModel);
  const modelRef = useRef(model);
  const [templates, setTemplates] = useState<BlockTemplate[]>([]);
  const templatesRef = useRef(templates);
  const [partTemplates, setPartTemplates] = useState<PartTemplate[]>([]);
  const partTemplatesRef = useRef(partTemplates);
  const [createdPart, setCreatedPart] = useState<PartTemplate | null>(null);
  const [paletteTab, setPaletteTab] = useState<"blocks" | "parts">("blocks");
  const [newPartDialogOpen, setNewPartDialogOpen] = useState(false);
  const newPartTargetBlockId = useRef<string | null>(null);
  const copiedBlock = useRef<SimulationBlock | null>(null);
  const runRequestInFlight = useRef(false);
  const saveRequestInFlight = useRef(false);
  const [runFeedback, setRunFeedback] = useState<RunFeedback | null>(null);
  const [loadingMessage, setLoadingMessage] = useState<string | null>(
    "Loading saved design…",
  );
  const [settings, setSettings] = useState(DEFAULT_EDITOR_SETTINGS);
  const [sampleLoadPending, setSampleLoadPending] = useState(false);
  const [playback, setPlayback] = useState<SimulationPlaybackState | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const undoStack = useRef<EditorUndoAction[]>([]);
  const [pendingSourceId, setPendingSourceId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [hoveredBlockId, setHoveredBlockId] = useState<string | null>(null);
  const [movingBlockId, setMovingBlockId] = useState<string | null>(null);
  const [placementTemplateId, setPlacementTemplateId] = useState<string | null>(
    null,
  );
  const [saveMessage, setSaveMessage] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [newTemplateName, setNewTemplateName] = useState("");
  const [newTemplateType, setNewTemplateType] = useState<BlockType>("assembler");
  const [addTemplateError, setAddTemplateError] = useState("");
  const addTemplateDialogRef = useRef<HTMLDialogElement>(null);
  const settingsDialogRef = useRef<HTMLDialogElement>(null);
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

  useEffect(() => {
    try {
      const serialized = window.localStorage.getItem(EDITOR_STORAGE_KEY);
      const saved = parseEditorStorage(serialized);
      if (saved) {
        modelRef.current = saved.model;
        templatesRef.current = saved.templates;
        partTemplatesRef.current = saved.parts;
        setModel(saved.model);
        setTemplates(saved.templates);
        setPartTemplates(saved.parts);
      } else {
        const demo = createDemoSimulationModel();
        modelRef.current = demo;
        setModel(demo);
        if (serialized) {
          setSaveMessage("Saved design is invalid; loaded the sample line instead.");
        }
      }
    } catch {
      setSaveMessage("Could not load the saved design from browser storage.");
    } finally {
      try {
        const serializedSettings = window.localStorage.getItem(
          EDITOR_SETTINGS_KEY,
        );
        if (serializedSettings) {
          const parsed: unknown = JSON.parse(serializedSettings);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            "verifyDesignOnSave" in parsed &&
            typeof parsed.verifyDesignOnSave === "boolean" &&
            "confirmBeforeLoadSample" in parsed &&
            typeof parsed.confirmBeforeLoadSample === "boolean" &&
            "defaultPlaybackSpeed" in parsed &&
            isPlaybackSpeed(parsed.defaultPlaybackSpeed) &&
            (!("darkMode" in parsed) || typeof parsed.darkMode === "boolean")
          ) {
            setSettings({
              verifyDesignOnSave: parsed.verifyDesignOnSave,
              confirmBeforeLoadSample: parsed.confirmBeforeLoadSample,
              defaultPlaybackSpeed: parsed.defaultPlaybackSpeed,
              darkMode: "darkMode" in parsed ? parsed.darkMode === true : false,
            });
          } else {
            setSaveMessage("Saved editor settings are invalid; using defaults.");
          }
        }
      } catch {
        setSaveMessage("Could not load editor settings from browser storage.");
      }
      setLoadingMessage(null);
    }
  }, []);

  useEffect(() => {
    const healthUrl = getHealthUrl(runEndpoint) ?? getHealthUrl(verifyEndpoint);
    if (!healthUrl) {
      return;
    }
    let cancelled = false;
    void fetch(healthUrl)
      .then((response) => {
        if (!cancelled && !response.ok) {
          setSaveMessage((previous) =>
            previous
              ? previous
              : withApiHint(
                  healthUrl,
                  `Go API health check failed with status ${response.status}`,
                ),
          );
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSaveMessage((previous) =>
            previous
              ? previous
              : withApiHint(healthUrl, "Cannot reach the Go API"),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [runEndpoint, verifyEndpoint]);

  useEffect(() => {
    if (!playback?.isPlaying) {
      return;
    }

    let previousFrame = performance.now();
    const timer = window.setInterval(() => {
      const currentFrame = performance.now();
      const elapsedMilliseconds = currentFrame - previousFrame;
      previousFrame = currentFrame;
      setPlayback((current) =>
        current ? advancePlayback(current, elapsedMilliseconds) : current,
      );
    }, 50);

    return () => window.clearInterval(timer);
  }, [playback?.isPlaying]);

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

  function commitModel(nextModel: typeof model) {
    modelRef.current = nextModel;
    setModel(nextModel);
  }

  function commitTemplates(nextTemplates: BlockTemplate[]) {
    templatesRef.current = nextTemplates;
    setTemplates(nextTemplates);
  }

  function commitPartTemplates(nextParts: PartTemplate[]) {
    partTemplatesRef.current = nextParts;
    setPartTemplates(nextParts);
  }

  async function saveDesign(): Promise<boolean> {
    if (saveRequestInFlight.current) {
      return false;
    }
    saveRequestInFlight.current = true;
    try {
      if (settings.verifyDesignOnSave) {
        setLoadingMessage("Verifying design…");
        let response: Response;
        try {
          response = await fetch(verifyEndpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ schematic: createSchematic(modelRef.current) }),
          });
        } catch {
          throw new Error(
            withApiHint(
              verifyEndpoint,
              "Design verification failed: cannot reach the Go API",
            ),
          );
        }
        const result: unknown = await response.json().catch(() => undefined);
        if (!response.ok) {
          const detail = extractVerifyDetail(result, response.status);
          if (response.status === 403 || response.status === 503) {
            throw new Error(withApiHint(verifyEndpoint, detail));
          }
          throw new Error(detail);
        }
        if (
          typeof result === "object" &&
          result !== null &&
          "valid" in result &&
          (result as { valid?: unknown }).valid === false
        ) {
          throw new Error(extractVerifyDetail(result, response.status));
        }
      }
      window.localStorage.setItem(
        EDITOR_STORAGE_KEY,
        serializeEditorStorage({
          model: modelRef.current,
          templates: templatesRef.current,
          parts: partTemplatesRef.current,
        }),
      );
      setSaveMessage(
        settings.verifyDesignOnSave
          ? "Design verified and saved on this device."
          : "Design saved on this device.",
      );
      return true;
    } catch (error) {
      setSaveMessage(
        error instanceof Error
          ? `Design was not saved: ${error.message}`
          : "Design was not saved because an unexpected error occurred.",
      );
      return false;
    } finally {
      saveRequestInFlight.current = false;
      setLoadingMessage(null);
    }
  }

  function handleExportSchematic() {
    const schematic = createSchematic(modelRef.current);
    const blob = new Blob([JSON.stringify(schematic, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "factory-schematic.json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    setSaveMessage("Exported factory-schematic.json.");
  }

  async function handleImportFile(file: File) {
    try {
      const text = await file.text();
      const value: unknown = JSON.parse(text);
      const stored = parseEditorStorage(
        typeof value === "string" ? value : JSON.stringify(value),
      );
      if (stored) {
        modelRef.current = stored.model;
        templatesRef.current = stored.templates;
        partTemplatesRef.current = stored.parts;
        setModel(stored.model);
        setTemplates(stored.templates);
        setPartTemplates(stored.parts);
      } else {
        const imported = parseSchematicModel(value);
        if (!imported) {
          throw new Error("not a valid factory schematic or editor export");
        }
        commitModel(imported);
      }
      undoStack.current = [];
      setPlayback(null);
      setRunFeedback(null);
      setSelectedBlockId(null);
      setHoveredBlockId(null);
      setSelectedWireId(null);
      setPendingSourceId(null);
      setMovingBlockId(null);
      setPlacementTemplateId(null);
      setSaveMessage("Imported schematic from file.");
    } catch {
      setSaveMessage(
        "Import failed: file is not a valid factory-schematic.json.",
      );
    } finally {
      if (importInputRef.current) {
        importInputRef.current.value = "";
      }
    }
  }

  function updateSettings(nextSettings: EditorSettings) {
    try {
      window.localStorage.setItem(
        EDITOR_SETTINGS_KEY,
        JSON.stringify(nextSettings),
      );
      setSettings(nextSettings);
    } catch {
      setSaveMessage("Could not save editor settings to browser storage.");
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
        undoStack.current.push({ type: "remove", blockId: id });
        commitModel(
          placeBlock(modelRef.current, id, position, source.config),
        );
        setSelectedBlockId(id);
        setSelectedWireId(null);
        setSaveMessage(`${source.config.name} pasted onto the grid.`);
        return;
      }

      if (
        modifierPressed &&
        !event.shiftKey &&
        event.key.toLowerCase() === "z"
      ) {
        const action = undoStack.current[undoStack.current.length - 1];
        if (!action) {
          return;
        }

        const current = modelRef.current;
        let nextModel = current;
        if (action.type === "remove") {
          nextModel = deleteBlock(current, action.blockId);
        } else if (action.type === "restore") {
          nextModel = restoreBlock(
            current,
            action.block,
            action.wires,
            action.index,
          );
        } else if (action.type === "remove-wire") {
          nextModel = deleteWire(current, action.wireId);
        } else {
          const wires = [...current.wires];
          const existingIndex = wires.findIndex(
            (wire) => wire.id === action.wire.id,
          );
          if (existingIndex >= 0) {
            wires[existingIndex] = action.wire;
          } else {
            wires.splice(Math.min(action.index, wires.length), 0, action.wire);
          }
          nextModel = { ...current, wires };
        }
        if (nextModel === current) {
          return;
        }

        event.preventDefault();
        undoStack.current.pop();
        commitModel(nextModel);
        if (action.type === "remove" || action.type === "restore") {
          setSelectedBlockId(
            action.type === "remove" ? null : action.block.id,
          );
          setSelectedWireId(null);
        } else {
          setSelectedBlockId(null);
          setSelectedWireId(
            action.type === "restore-wire" ? action.wire.id : null,
          );
        }
        setHoveredBlockId(null);
        setMovingBlockId(null);
        setPendingSourceId(null);
      }
    }

    window.addEventListener("keydown", handleEditorShortcuts);
    return () => window.removeEventListener("keydown", handleEditorShortcuts);
  }, [inspectedBlock, settings, state, fullscreen]);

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
    const nextModel = placeBlock(
      modelRef.current,
      id,
      position,
      config,
    );
    if (nextModel !== modelRef.current) {
      undoStack.current.push({ type: "remove", blockId: id });
      commitModel(nextModel);
      setSelectedBlockId(id);
      if (template || config) {
        setSaveMessage(`${config?.name} placed. Choose another palette block or press Esc.`);
      }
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
        commitModel(
          updateBlockConfig(modelRef.current, targetBlockId, {
            parts: updatedParts,
          }),
        );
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

  function handleMoveBlock(blockId: string, position: GridPosition) {
    const current = modelRef.current;
    const updated = moveBlock(current, blockId, position);
    if (updated !== current) {
      commitModel(updated);
      setMovingBlockId((current) => (current === blockId ? null : current));
      setHoveredBlockId(null);
      setSelectedBlockId(blockId);
    }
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

    const connectedWires = current.wires.filter(
      (wire) => wire.from === blockId || wire.to === blockId,
    );
    const nextModel = deleteBlock(current, blockId);
    if (nextModel === current) {
      return;
    }
    undoStack.current.push({
      type: "restore",
      block,
      index: current.blocks.indexOf(block),
      wires: connectedWires,
    });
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

    if (pendingSourceId !== blockId) {
      const wireId = `wire-${nextWireId.current++}`;
      const current = modelRef.current;
      const nextModel = connectBlocks(
        current,
        wireId,
        pendingSourceId,
        blockId,
      );
      if (nextModel !== current) {
        undoStack.current.push({ type: "remove-wire", wireId });
        commitModel(nextModel);
      }
    }

    setPendingSourceId(null);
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
    undoStack.current = [];
    setPlayback(null);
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
    commitModel(createSimulationModel());
    undoStack.current = [];
    setPlayback(null);
    setRunFeedback(null);
    setSelectedBlockId(null);
    setHoveredBlockId(null);
    setSelectedWireId(null);
    setPendingSourceId(null);
    setMovingBlockId(null);
    setPlacementTemplateId(null);
    setConfirmClear(false);
    setSaveMessage("Grid cleared. Save to keep the empty design after restart.");
  }

  function handlePartsChange(blockId: string, parts: FactoryPart[]) {
    commitModel(updateBlockConfig(modelRef.current, blockId, { parts }));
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
    const index = current.wires.findIndex((wire) => wire.id === inspectedWire.id);
    const nextModel = reverseWire(current, inspectedWire.id);
    if (nextModel !== current && index >= 0) {
      undoStack.current.push({
        type: "restore-wire",
        wire: current.wires[index],
        index,
      });
      commitModel(nextModel);
    }
  }

  function handleDeleteWire() {
    if (!inspectedWire) {
      return;
    }

    const current = modelRef.current;
    const index = current.wires.findIndex((wire) => wire.id === inspectedWire.id);
    const nextModel = deleteWire(current, inspectedWire.id);
    if (nextModel !== current && index >= 0) {
      undoStack.current.push({
        type: "restore-wire",
        wire: current.wires[index],
        index,
      });
      commitModel(nextModel);
      setSelectedWireId(null);
    }
  }

  function handleWireDelayChange(delayTicks: number) {
    if (!inspectedWire) {
      return;
    }

    const current = modelRef.current;
    const index = current.wires.findIndex((wire) => wire.id === inspectedWire.id);
    const nextModel = updateWireDelay(current, inspectedWire.id, delayTicks);
    if (nextModel !== current && index >= 0) {
      undoStack.current.push({
        type: "restore-wire",
        wire: current.wires[index],
        index,
      });
      commitModel(nextModel);
    }
  }

  async function handleModeChange(nextState: SimulationState) {
    setState(nextState);
    setPendingSourceId(null);
    setMovingBlockId(null);
    if (nextState !== SimulationState.Running) {
      setPlayback((current) =>
        current ? setPlaybackPlaying(current, false) : current,
      );
    }
    if (nextState !== SimulationState.Running || runRequestInFlight.current) {
      return;
    }

    runRequestInFlight.current = true;
    setPlayback(null);
    setLoadingMessage("Running simulation…");
    setRunFeedback({ status: "submitting", message: "Submitting schematic…" });

    try {
      const schematic = createSchematic(modelRef.current);
      let verifyResponse: Response;
      try {
        verifyResponse = await fetch(verifyEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schematic }),
        });
      } catch {
        throw new Error(
          withApiHint(
            verifyEndpoint,
            "Design verification failed: cannot reach the Go API",
          ),
        );
      }
      if (!verifyResponse.ok) {
        const verifyResult: unknown = await verifyResponse
          .json()
          .catch(() => undefined);
        const detail = extractVerifyDetail(verifyResult, verifyResponse.status);
        setState(SimulationState.Edit);
        setRunFeedback({
          status: "error",
          message:
            verifyResponse.status === 403 || verifyResponse.status === 503
              ? withApiHint(verifyEndpoint, detail)
              : detail,
        });
        return;
      }
      {
        const verifyResult: unknown = await verifyResponse
          .clone()
          .json()
          .catch(() => undefined);
        if (
          typeof verifyResult === "object" &&
          verifyResult !== null &&
          "valid" in verifyResult &&
          (verifyResult as { valid?: unknown }).valid === false
        ) {
          const detail = extractVerifyDetail(verifyResult, verifyResponse.status);
          setState(SimulationState.Edit);
          setRunFeedback({ status: "error", message: detail });
          return;
        }
      }

      let response: Response;
      try {
        response = await fetch(runEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schematic }),
        });
      } catch {
        throw new Error(
          withApiHint(runEndpoint, "Run request failed: cannot reach the Go API"),
        );
      }

      const result: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const message = extractRunError(result, response.status);
        if (response.status === 403 || response.status === 503) {
          throw new Error(withApiHint(runEndpoint, message));
        }
        throw new Error(message);
      }

      const runResult = parseSimulationRunResult(result);

      setRunFeedback({
        status: "completed",
        message: "Run response received.",
      });
      setPlayback(
        setPlaybackSpeed(
          createPlaybackState(runResult.events),
          settings.defaultPlaybackSpeed,
        ),
      );
    } catch (error) {
      setRunFeedback({
        status: "error",
        message:
          error instanceof Error ? error.message : "Simulation run failed.",
      });
    } finally {
      runRequestInFlight.current = false;
      setLoadingMessage(null);
    }
  }

  return (
    <SimulationFrame
      state={state}
      ariaBusy={loadingMessage !== null}
      darkMode={settings.darkMode}
    >
      <div
        onMouseLeave={clearInspectorHover}
        className={
          fullscreen
            ? "absolute inset-0 flex min-h-0 items-center justify-center"
            : "absolute left-1/2 top-14 bottom-36 flex w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 min-h-0 items-center justify-center gap-4"
        }
      >
        <SimulationGrid
          model={model}
          state={state}
          playbackEvents={
            state === SimulationState.Running ? (playback?.events ?? []) : []
          }
          playbackTime={
            state === SimulationState.Running ? (playback?.currentTime ?? 0) : 0
          }
          pendingSourceId={pendingSourceId}
          movingBlockId={movingBlockId}
          activeBlockId={inspectedBlock?.id ?? null}
          activeWireId={selectedWireId}
          expandToFill={fullscreen}
          onToggleFullscreen={() => setFullscreen((value) => !value)}
          onPlace={handlePlace}
          onMoveBlock={handleMoveBlock}
          onWireBlock={handleWireBlock}
          onDeleteBlock={handleDeleteBlockById}
          onSelectBlock={handleSelectBlock}
          onSelectWire={handleSelectWire}
          onHoverBlock={setHoveredBlockId}
          onCancelWire={() => setPendingSourceId(null)}
        />
        <div
          className={
            fullscreen
              ? "absolute bottom-4 right-4 top-4 z-20 overflow-y-auto [&>aside]:max-h-none [&>aside]:w-80"
              : "contents"
          }
        >
        {inspectedWire && wireFromBlock && wireToBlock ? (
          <ConnectionInspector
            fromBlock={wireFromBlock}
            toBlock={wireToBlock}
            delayTicks={inspectedWire.delayTicks}
            editable={state === SimulationState.Edit}
            onDelayChange={handleWireDelayChange}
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
            editable={state === SimulationState.Edit}
            moveMode={Boolean(
              inspectedBlock && movingBlockId === inspectedBlock.id,
            )}
            onChange={
              inspectedBlock
                ? (updates) =>
                    commitModel(
                      updateBlockConfig(
                        modelRef.current,
                        inspectedBlock.id,
                        updates,
                      ),
                    )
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
          />
        )}
        </div>
      </div>
      {state === SimulationState.Running ? (
        playback ? (
          <SimulationRunBar
            playback={playback}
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
                current
                  ? seekPlayback(current, getPlaybackStartTime(current))
                  : current,
              )
            }
            onPlaybackSpeedChange={(speed) =>
              setPlayback((current) =>
                current ? setPlaybackSpeed(current, speed) : current,
              )
            }
          />
        ) : runFeedback ? (
          <div
            role={runFeedback.status === "error" ? "alert" : "status"}
            aria-live={runFeedback.status === "error" ? "assertive" : "polite"}
            className={`absolute bottom-4 left-1/2 flex h-28 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 items-center gap-3 overflow-y-auto rounded-xl border px-4 py-3 text-xs shadow-sm ${
              runFeedback.status === "error"
                ? "border-red-200 bg-red-50 text-red-800"
                : "border-neutral-200 bg-white/95 text-neutral-600"
            }`}
          >
            <p className="font-semibold">
              {runFeedback.status === "error" ? "Run failed" : "Running simulation"}
            </p>
            <p className="whitespace-pre-wrap break-words">
              {runFeedback.message}
            </p>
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
        className="absolute bottom-4 left-1/2 flex h-28 w-[min(1104px,calc(100%-2rem))] -translate-x-1/2 flex-col overflow-hidden rounded-xl border border-neutral-300 bg-white/95 shadow-sm"
      >
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-neutral-200 px-4">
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
          </div>
          <div className="flex min-w-0 items-center gap-2">
            {saveMessage && (
              <span role="status" className="min-w-0 max-w-40 truncate text-xs text-neutral-500">
                {saveMessage}
              </span>
            )}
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
            {paletteTab === "blocks" && (
              <PartEditor
                blocks={model.blocks}
                partTemplates={partTemplates}
                createdPart={createdPart}
                editable={state === SimulationState.Edit}
                onSave={handlePartsChange}
                onCreatePart={openNewPartDialog}
              />
            )}
          </div>
        </div>
        <div className="flex min-h-0 flex-1 items-center gap-2 overflow-x-auto px-4">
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
            return (
              <button
                key={template.id}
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
                className={`shrink-0 rounded-lg border px-3 py-2 text-xs font-semibold transition-shadow hover:shadow-sm disabled:cursor-not-allowed disabled:opacity-50 ${
                  placementTemplateId === template.id
                    ? "ring-2 ring-indigo-500 ring-offset-1"
                    : ""
                }`}
              >
                + {template.config.name}
              </button>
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
            partTemplates.map((template) => (
              <div
                key={template.id}
                className="flex shrink-0 items-center gap-2 rounded-lg border border-neutral-200 bg-white px-3 py-2"
              >
                <span className="text-xs font-semibold text-neutral-800">
                  {template.name}
                </span>
                <span className="text-xs text-neutral-500">
                  {PART_TYPE_LABELS[template.part.type]}
                </span>
              </div>
            ))}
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
      {sampleLoadPending && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-neutral-950/30 p-4 backdrop-blur-[1px]">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="load-sample-confirm-title"
            aria-describedby="load-sample-confirm-description"
            className="w-full max-w-sm rounded-xl border border-neutral-200 bg-white p-5 shadow-xl"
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
              <button
                type="button"
                title="Export schematic as factory-schematic.json"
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
      {loadingMessage && (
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
