import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  BLOCK_TYPE_COLORS,
  STATUS_PRESENTATION,
  buildDayIndex,
  createGrid,
  deriveBufferFill,
  deriveDayGridState,
  deriveJobMarkerDescriptors,
  deriveUnresolvedReferences,
  getBlockDayAggregate,
  getBlockType,
  getDayAggregates,
  getGridPosition,
  getSnapshotAtDay,
  positionToPoint,
  resolveBlockReference,
  SimulationState,
  type GridPosition,
  type GridPoint,
  type SimulationEvent,
  type SimulationModel,
  type StatusPresentationKey,
} from "@orbit/sim-view";
import {
  AlertTriangle,
  Info,
  Maximize,
  Minimize,
  PackageMinus,
  Recycle,
  Trash2,
  X,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../ui/tooltip";
import {
  findBlockInDirection,
  offsetGridPosition,
  resolveGridKeyAction,
} from "./keyboard-nav";

const GRID = createGrid();
const CONNECTION_COLORS = [
  "#0072B2",
  "#D55E00",
  "#009E73",
  "#CC79A7",
  "#E69F00",
  "#56B4E9",
];

export interface SimulationGridProps {
  model: SimulationModel;
  state: SimulationState;
  playbackEvents: readonly SimulationEvent[];
  playbackTime: number;
  pendingSourceId: string | null;
  movingBlockId: string | null;
  activeBlockId: string | null;
  activeWireId: string | null;
  /** A palette block type is armed; Enter/Space places it on an empty cell. */
  placementArmed?: boolean;
  expandToFill?: boolean;
  onToggleFullscreen(): void;
  onPlace(position: GridPosition): void;
  onMoveBlock(
    blockId: string,
    position: GridPosition,
    options?: { keepMoveMode?: boolean },
  ): void;
  onWireBlock(blockId: string): void;
  /**
   * Drag-connect completion. `targetId` is null when the pointer was
   * released over empty grid space; the editor surfaces the relevant
   * rejection message (self/duplicate/empty) instead of failing silently.
   */
  onDragConnect(fromId: string, targetId: string | null): void;
  onDeleteBlock(blockId: string): void;
  /** Delete/Backspace on a focused connection (existing undo semantics). */
  onDeleteWire?(wireId: string): void;
  onSelectBlock(blockId: string): void;
  onSelectWire(wireId: string): void;
  /** Focus and pointer hover both drive the inspector; null clears it. */
  onHoverBlock(blockId: string | null): void;
  onCancelWire(): void;
}

interface BlockDrag {
  blockId: string;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
}

interface ConnectDrag {
  fromId: string;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  point: GridPoint;
}

interface Camera {
  zoom: number;
  panX: number;
  panY: number;
}

interface PanPointer {
  pointerId: number;
  x: number;
  y: number;
  moved: boolean;
}

type MachineState = "idle" | "working" | "completed" | "failed" | "offline";

interface Workpiece {
  job: string;
  block?: string;
  move?: {
    from: string;
    to: string;
    time: number;
  };
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_STEP = 1.15;
const MARKER_COLUMNS = 5;
const MARKER_SPACING = 13;

/**
 * Offset for the nth WIP marker at one block. Markers wrap into rows
 * instead of cycling five positions, so every job in a multi-job block
 * keeps a distinct slot no matter how many jobs there are.
 */
function getMarkerOffset(slot: number) {
  const row = Math.floor(slot / MARKER_COLUMNS);
  const column = slot % MARKER_COLUMNS;
  return {
    x: (column - (MARKER_COLUMNS - 1) / 2) * MARKER_SPACING,
    y: 18 + row * MARKER_SPACING,
  };
}

function getArrowHead(from: GridPoint, to: GridPoint) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  const directionX = dx / length;
  const directionY = dy / length;
  const tipX = to.x - directionX * 20;
  const tipY = to.y - directionY * 20;
  const baseX = tipX - directionX * 11;
  const baseY = tipY - directionY * 11;
  const perpendicularX = -directionY * 6;
  const perpendicularY = directionX * 6;

  return `${tipX},${tipY} ${baseX + perpendicularX},${baseY + perpendicularY} ${baseX - perpendicularX},${baseY - perpendicularY}`;
}

function getConnectionColor(id: string) {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) | 0;
  }
  return CONNECTION_COLORS[Math.abs(hash) % CONNECTION_COLORS.length];
}

export function SimulationGrid({
  model,
  state,
  playbackEvents,
  playbackTime,
  pendingSourceId,
  movingBlockId,
  activeBlockId,
  activeWireId,
  placementArmed = false,
  onPlace,
  onMoveBlock,
  onWireBlock,
  onDragConnect,
  onDeleteBlock,
  onDeleteWire,
  onToggleFullscreen,
  expandToFill = false,
  onSelectBlock,
  onSelectWire,
  onHoverBlock,
  onCancelWire,
}: SimulationGridProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const trashRef = useRef<HTMLDivElement>(null);
  const panPointer = useRef<PanPointer | null>(null);
  const blockDrag = useRef<BlockDrag | null>(null);
  const connectDrag = useRef<ConnectDrag | null>(null);
  const spaceHeld = useRef(false);
  const suppressClick = useRef(false);
  const [dragPreview, setDragPreview] = useState<{
    blockId: string;
    position: GridPosition;
  } | null>(null);
  const [connectPreview, setConnectPreview] = useState<{
    fromId: string;
    point: GridPoint;
  } | null>(null);
  const [dragOverTrash, setDragOverTrash] = useState(false);
  const [camera, setCamera] = useState<Camera>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const [showInstructions, setShowInstructions] = useState(false);
  const instructionsDialogRef = useRef<HTMLDialogElement>(null);
  const blockRefs = useRef(new Map<string, HTMLButtonElement>());
  const keyboardActive = useRef(false);
  const [keyboardCursor, setKeyboardCursor] = useState<GridPosition>(
    () => model.blocks[0] ?? { column: 63, row: 63 },
  );
  const [cursorVisible, setCursorVisible] = useState(false);
  const [viewport, setViewport] = useState({ width: 800, height: 600 });
  const half = GRID.extent / 2;
  const interactive = state === SimulationState.Edit;
  const fitScale = Math.min(viewport.width / 800, viewport.height / 600);
  const screenScale = fitScale * camera.zoom;
  const pendingSource = model.blocks.find(
    (block) => block.id === pendingSourceId,
  );
  const pendingPoint = pendingSource
    ? positionToPoint(pendingSource, GRID)
    : undefined;
  const machineStates = new Map<string, MachineState>();
  const resolveBlock = (reference: string) =>
    resolveBlockReference(reference, model.blocks);
  // Snapshot path: when the stream carries day_snapshots, state comes from
  // the snapshot at the current day instead of replaying events. Streams
  // without snapshots (demo) keep the legacy replay-from-scratch below.
  const dayIndex = buildDayIndex(playbackEvents);
  const hasDaySnapshots = dayIndex.days.length > 0;
  const daySnapshot = hasDaySnapshots
    ? getSnapshotAtDay(dayIndex, playbackTime)
    : undefined;
  const snapshotGridState = hasDaySnapshots
    ? deriveDayGridState(daySnapshot, model.blocks)
    : null;
  // KTD8: intraday events are current-day badges only. They never feed
  // buffer levels, stacks, or machine state, which stay snapshot-driven.
  const dayAggregates = hasDaySnapshots
    ? getDayAggregates(playbackEvents, model.blocks)
    : undefined;
  const jobMarkerDescriptors = hasDaySnapshots
    ? deriveJobMarkerDescriptors(daySnapshot, model.blocks)
    : [];
  const unresolvedReferences = hasDaySnapshots
    ? deriveUnresolvedReferences(daySnapshot, model.blocks)
    : [];
  if (snapshotGridState) {
    for (const [blockId, machineState] of snapshotGridState.machineStates) {
      machineStates.set(blockId, machineState);
    }
  }

  let workpiece: Workpiece | null = null;
  let activeOrder: string | null = null;

  for (const event of playbackEvents) {
    if (snapshotGridState) {
      break;
    }
    if (event.time > playbackTime) {
      break;
    }

    switch (event.type) {
      case "order_released":
        activeOrder = event.payload.order;
        break;
      case "job_created":
        workpiece = {
          job: event.payload.job,
          block: model.blocks.find((block) => block.config.enabled)?.id,
        };
        break;
      case "job_moved":
        workpiece = {
          job: event.payload.job,
          move: {
            from: event.payload.from,
            to: event.payload.to,
            time: event.time,
          },
        };
        break;
      case "step_started": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(resource.id, "working");
          if (workpiece?.job === event.payload.job) {
            workpiece = { job: workpiece.job, block: resource.id };
          }
        }
        break;
      }
      case "step_finished": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(resource.id, "completed");
          if (workpiece?.job === event.payload.job) {
            workpiece = { job: workpiece.job, block: resource.id };
          }
        }
        break;
      }
      case "step_interrupted": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(resource.id, "failed");
        }
        break;
      }
      case "resource_failed": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(resource.id, "failed");
        }
        break;
      }
      case "resource_repaired": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(resource.id, "idle");
        }
        break;
      }
      case "resource_shift": {
        const resource = resolveBlock(event.payload.resource);
        if (resource) {
          machineStates.set(
            resource.id,
            event.payload.on_shift ? "idle" : "offline",
          );
        }
        break;
      }
      case "order_completed":
      case "order_cancelled":
        if (!activeOrder || activeOrder === event.payload.order) {
          workpiece = null;
        }
        break;
    }
  }

  let workpiecePosition: GridPoint | undefined;
  const move = workpiece?.move;
  if (move) {
    const from = resolveBlock(move.from);
    const to = resolveBlock(move.to);
    if (from && to) {
      const connection = model.wires.find(
        (wire) => wire.from === from.id && wire.to === to.id,
      );
      if (connection) {
        const start = positionToPoint(from, GRID);
        const end = positionToPoint(to, GRID);
        const arrival = playbackEvents.find(
          (event) =>
            event.time > move.time &&
            event.type === "step_started" &&
            event.payload.job === workpiece?.job &&
            event.payload.resource === move.to,
        )?.time;
        const travelDuration = Math.max(
          1,
          (arrival ?? move.time + 2) - move.time,
        );
        const progress = Math.min(
          1,
          Math.max(0, (playbackTime - move.time) / travelDuration),
        );
        workpiecePosition = {
          x: start.x + (end.x - start.x) * progress,
          y: start.y + (end.y - start.y) * progress,
        };
      } else {
        workpiecePosition = positionToPoint(to, GRID);
      }
    }
  } else if (workpiece?.block) {
    const block = model.blocks.find((item) => item.id === workpiece?.block);
    if (block) {
      workpiecePosition = positionToPoint(block, GRID);
    }
  }

  useEffect(() => {
    const dialog = instructionsDialogRef.current;
    if (showInstructions && dialog && !dialog.open) {
      dialog.showModal();
    }
  }, [showInstructions]);

  // Entering move mode (inspector button) moves focus onto the block so
  // the documented arrow-key nudge works immediately, without a trip
  // back through the palette or a mouse click.
  useEffect(() => {
    if (!movingBlockId) {
      return;
    }
    const block = model.blocks.find((candidate) => candidate.id === movingBlockId);
    if (!block) {
      return;
    }
    setKeyboardCursor({ column: block.column, row: block.row });
    keyboardActive.current = true;
    setCursorVisible(true);
    blockRefs.current.get(block.id)?.focus();
  }, [movingBlockId, model.blocks]);

  function getPositionFromClientPoint(clientX: number, clientY: number) {
    const bounds = gridRef.current?.getBoundingClientRect();

    if (!bounds) {
      return undefined;
    }

    return getGridPosition(
      {
        x:
          (clientX - bounds.left - bounds.width / 2) / screenScale -
          camera.panX,
        y:
          (clientY - bounds.top - bounds.height / 2) / screenScale -
          camera.panY,
      },
      GRID,
    );
  }

  /** Unquantized grid-space point for the drag-wire preview line. */
  function getWorldPointFromClientPoint(
    clientX: number,
    clientY: number,
  ): GridPoint | undefined {
    const bounds = gridRef.current?.getBoundingClientRect();
    if (!bounds) {
      return undefined;
    }
    return {
      x:
        (clientX - bounds.left - bounds.width / 2) / screenScale -
        camera.panX,
      y:
        (clientY - bounds.top - bounds.height / 2) / screenScale -
        camera.panY,
    };
  }

  useEffect(() => {
    const element = gridRef.current;
    if (!element) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      setViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && connectDrag.current) {
        connectDrag.current = null;
        setConnectPreview(null);
      }
      if (
        event.code === "Space" &&
        !(event.target instanceof HTMLElement && event.target.isContentEditable) &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement) &&
        !(event.target instanceof Element && event.target.closest("[role='button'], button"))
      ) {
        spaceHeld.current = true;
        event.preventDefault();
      }
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (event.code === "Space") {
        spaceHeld.current = false;
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, []);

  useEffect(() => {
    const element = gridRef.current;
    if (!element) {
      return;
    }

    function handleWheel(event: globalThis.WheelEvent) {
      event.preventDefault();
      const bounds = gridRef.current?.getBoundingClientRect();
      if (!bounds) {
        return;
      }

      setCamera((current) => {
        const zoom = Math.min(
          MAX_ZOOM,
          Math.max(
            MIN_ZOOM,
            current.zoom * (event.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
          ),
        );
        if (zoom === current.zoom) {
          return current;
        }

        const pointerX =
          (event.clientX - bounds.left - bounds.width / 2) / fitScale;
        const pointerY =
          (event.clientY - bounds.top - bounds.height / 2) / fitScale;
        const worldX = pointerX / current.zoom - current.panX;
        const worldY = pointerY / current.zoom - current.panY;

        return {
          zoom,
          panX: pointerX / zoom - worldX,
          panY: pointerY / zoom - worldY,
        };
      });
    }

    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => element.removeEventListener("wheel", handleWheel);
  }, [fitScale]);

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    const canPan = event.button === 1 || (event.button === 0 && spaceHeld.current);
    if (!canPan) {
      return;
    }

    event.preventDefault();
    panPointer.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const pan = panPointer.current;
    if (!pan || pan.pointerId !== event.pointerId) {
      return;
    }

    const deltaX = event.clientX - pan.x;
    const deltaY = event.clientY - pan.y;
    if (deltaX !== 0 || deltaY !== 0) {
      pan.moved = true;
      setCamera((current) => ({
        ...current,
        panX: current.panX + deltaX / screenScale,
        panY: current.panY + deltaY / screenScale,
      }));
      pan.x = event.clientX;
      pan.y = event.clientY;
    }
  }

  function finishPan(event: PointerEvent<HTMLDivElement>) {
    const pan = panPointer.current;
    if (!pan || pan.pointerId !== event.pointerId) {
      return;
    }
    suppressClick.current = pan.moved;
    panPointer.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleGridClick(event: MouseEvent<HTMLDivElement>) {
    if (!interactive || event.button !== 0) {
      return;
    }

    const position = getPositionFromClientPoint(event.clientX, event.clientY);
    if (position) {
      if (movingBlockId) {
        onMoveBlock(movingBlockId, position);
      } else {
        onPlace(position);
      }
    }
  }

  function blockAtPosition(position: GridPosition) {
    return model.blocks.find(
      (block) =>
        block.column === position.column && block.row === position.row,
    );
  }

  function focusBlock(blockId: string) {
    blockRefs.current.get(blockId)?.focus();
  }

  /**
   * Keyboard entry point. Tab lands on the grid container; on keyboard
   * focus we move into the first block (or the remembered cursor cell) so
   * screen readers announce a real block rather than an empty region.
   * Pointer focus keeps the cursor where it was and does not steal focus.
   */
  function handleGridFocus(event: FocusEvent<HTMLDivElement>) {
    if (keyboardActive.current) {
      return;
    }
    keyboardActive.current = true;
    setCursorVisible(true);
    if (!event.currentTarget.matches(":focus-visible")) {
      return;
    }
    const entry = blockAtPosition(keyboardCursor) ?? model.blocks[0];
    if (entry) {
      setKeyboardCursor({ column: entry.column, row: entry.row });
      focusBlock(entry.id);
    }
  }

  function handleGridBlur(event: FocusEvent<HTMLDivElement>) {
    const next = event.relatedTarget;
    if (next instanceof Node && event.currentTarget.contains(next)) {
      return;
    }
    keyboardActive.current = false;
    setCursorVisible(false);
    onHoverBlock(null);
  }

  function handleGridKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (target instanceof HTMLElement) {
      if (
        target.isContentEditable ||
        target.closest("input, textarea, select, [role='textbox']")
      ) {
        return;
      }
      if (target.closest("[data-simulation-wire]")) {
        // Connection paths own their Enter/Space/Delete handling.
        return;
      }
      const chromeButton = target.closest("button");
      if (
        chromeButton &&
        !target.closest("[data-simulation-block], [data-connection-handle]")
      ) {
        // Info / zoom / fullscreen buttons keep their native activation.
        return;
      }
    }

    const cursorBlock = blockAtPosition(keyboardCursor);
    const action = resolveGridKeyAction(event.key, {
      hasBlockAtCursor: Boolean(cursorBlock),
      movingBlock: Boolean(movingBlockId),
      placementArmed,
      hasSelectedWire: Boolean(activeWireId),
      withModifier: event.ctrlKey || event.metaKey || event.altKey,
    });
    if (!action) {
      return;
    }
    const editingAction =
      action.type === "connect" ||
      action.type === "place" ||
      action.type === "nudge" ||
      action.type === "delete-block" ||
      action.type === "delete-wire";
    if (editingAction && !interactive) {
      return;
    }

    event.preventDefault();

    switch (action.type) {
      case "move-cursor": {
        // Jump block to block for fast keyboard navigation; with a block
        // type armed, arrows instead walk the cell cursor to an empty
        // placement target.
        const jump = placementArmed
          ? null
          : findBlockInDirection(
              model.blocks,
              keyboardCursor,
              action.direction,
            );
        if (jump) {
          setKeyboardCursor({ column: jump.column, row: jump.row });
          focusBlock(jump.id);
          return;
        }
        const next = offsetGridPosition(keyboardCursor, action.direction);
        setKeyboardCursor(next);
        const nextBlock = blockAtPosition(next);
        if (nextBlock) {
          focusBlock(nextBlock.id);
        } else {
          gridRef.current?.focus();
        }
        return;
      }
      case "nudge": {
        if (!movingBlockId) {
          return;
        }
        const movingBlock = model.blocks.find(
          (block) => block.id === movingBlockId,
        );
        if (!movingBlock) {
          return;
        }
        const next = offsetGridPosition(movingBlock, action.direction);
        setKeyboardCursor(next);
        onMoveBlock(movingBlockId, next, { keepMoveMode: true });
        return;
      }
      case "connect": {
        if (cursorBlock) {
          onWireBlock(cursorBlock.id);
        }
        return;
      }
      case "place": {
        onPlace(keyboardCursor);
        return;
      }
      case "delete-block": {
        if (!cursorBlock) {
          return;
        }
        gridRef.current?.focus();
        onDeleteBlock(cursorBlock.id);
        return;
      }
      case "delete-wire": {
        if (activeWireId) {
          onDeleteWire?.(activeWireId);
        }
        gridRef.current?.focus();
        return;
      }
      case "zoom": {
        adjustZoom(action.direction);
        return;
      }
      case "zoom-reset": {
        resetCamera();
        return;
      }
    }
  }

  function isOverTrash(clientX: number, clientY: number) {
    const rect = trashRef.current?.getBoundingClientRect();
    return (
      !!rect &&
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }

  function startBlockDrag(blockId: string, event: PointerEvent<HTMLButtonElement>) {
    if (!interactive || event.button !== 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    setDragOverTrash(false);
    blockDrag.current = {
      blockId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveBlockDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = blockDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) {
      return;
    }
    drag.moved = true;
    const position = getPositionFromClientPoint(event.clientX, event.clientY);
    if (position) {
      setDragPreview({ blockId: drag.blockId, position });
    }
    setDragOverTrash(isOverTrash(event.clientX, event.clientY));
  }

  function finishBlockDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = blockDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    blockDrag.current = null;
    setDragPreview(null);
    setDragOverTrash(false);
    if (drag.moved) {
      suppressClick.current = true;
      if (isOverTrash(event.clientX, event.clientY)) {
        onDeleteBlock(drag.blockId);
      } else {
        const position = getPositionFromClientPoint(event.clientX, event.clientY);
        if (position) {
          onMoveBlock(drag.blockId, position);
        }
      }
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function cancelBlockDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = blockDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    blockDrag.current = null;
    setDragPreview(null);
    setDragOverTrash(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function startConnectDrag(
    blockId: string,
    event: PointerEvent<HTMLButtonElement>,
  ) {
    // Space-pan wins; let the event bubble to the grid pan handler.
    if (!interactive || event.button !== 0 || spaceHeld.current) {
      return;
    }
    const fromBlock = model.blocks.find((block) => block.id === blockId);
    const fallback = fromBlock
      ? positionToPoint(fromBlock, GRID)
      : { x: 0, y: 0 };
    const point =
      getWorldPointFromClientPoint(event.clientX, event.clientY) ?? fallback;
    event.preventDefault();
    event.stopPropagation();
    connectDrag.current = {
      fromId: blockId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      point,
    };
    setConnectPreview({ fromId: blockId, point });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveConnectDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = connectDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    if (
      !drag.moved &&
      Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4
    ) {
      return;
    }
    drag.moved = true;
    const point = getWorldPointFromClientPoint(event.clientX, event.clientY);
    if (!point) {
      return;
    }
    drag.point = point;
    setConnectPreview({ fromId: drag.fromId, point });
  }

  function finishConnectDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = connectDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    connectDrag.current = null;
    setConnectPreview(null);
    suppressClick.current = true;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) {
      // Tap on the handle: arm from this block, or complete/cancel a
      // pending connection. This is the touch path for wiring.
      if (interactive) {
        onWireBlock(drag.fromId);
      }
      return;
    }
    const target = document.elementFromPoint(event.clientX, event.clientY);
    const blockElement =
      target instanceof Element
        ? target.closest("[data-simulation-block]")
        : null;
    const targetId = blockElement?.getAttribute("data-block-id") ?? null;
    onDragConnect(drag.fromId, targetId && targetId.length > 0 ? targetId : null);
  }

  function cancelConnectDrag(event: PointerEvent<HTMLButtonElement>) {
    const drag = connectDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }
    connectDrag.current = null;
    setConnectPreview(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if (pendingSourceId) {
      onCancelWire();
    }
    if (connectDrag.current) {
      connectDrag.current = null;
      setConnectPreview(null);
    }
  }

  function adjustZoom(direction: 1 | -1) {
    const bounds = gridRef.current?.getBoundingClientRect();
    if (!bounds) {
      return;
    }

    setCamera((current) => {
      const zoom = Math.min(
        MAX_ZOOM,
        Math.max(
          MIN_ZOOM,
          current.zoom * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP),
        ),
      );
      if (zoom === current.zoom) {
        return current;
      }

      const worldX = -current.panX;
      const worldY = -current.panY;
      return {
        zoom,
        panX: -worldX,
        panY: -worldY,
      };
    });
  }

  function resetCamera() {
    setCamera({ zoom: 1, panX: 0, panY: 0 });
  }

  return (
    <div
      ref={gridRef}
      data-simulation-grid
      data-sim-state={state}
      data-fullscreen={expandToFill ? "true" : "false"}
      role="application"
      tabIndex={0}
      aria-label="Simulation grid. Arrow keys move the cursor between cells and blocks; Enter or Space starts a connection from the focused block, or places the armed block type on an empty cell; Delete removes the focused block or selected connection; plus and minus zoom; zero resets the view."
      onKeyDown={handleGridKeyDown}
      onFocus={handleGridFocus}
      onBlur={handleGridBlur}
      onClick={handleGridClick}
      onClickCapture={(event) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onPointerDownCapture={() => {
        // A new press obsoletes any stale click suppression: without this,
        // a gesture whose click never fires (e.g. dropping a block on the
        // trash unmounts its button mid-gesture) would swallow the next click.
        suppressClick.current = false;
      }}
      onContextMenu={handleContextMenu}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={finishPan}
      onPointerCancel={finishPan}
      className={`relative h-full touch-pan-y overflow-hidden rounded-lg border border-[var(--sim-panel-border-strong)] bg-[var(--sim-panel-bg)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--sim-accent)] ${
        expandToFill
          ? "w-full max-w-none aspect-auto"
          : "w-auto max-w-[calc(100%-304px)] max-lg:max-w-none shrink-0 aspect-[4/3] max-h-[600px]"
      } ${
        panPointer.current
          ? "cursor-grabbing"
          : movingBlockId
            ? "cursor-move"
            : interactive
              ? "cursor-crosshair"
              : "cursor-default"
      }`}
    >
      <div
        className="pointer-events-none absolute left-1/2 top-1/2 h-[600px] w-[800px] origin-center"
        style={{
          transform: `translate(-50%, -50%) scale(${screenScale}) translate(${camera.panX}px, ${camera.panY}px)`,
        }}
      >
        <svg
          width={GRID.extent}
          height={GRID.extent}
          viewBox={`${-half} ${-half} ${GRID.extent} ${GRID.extent}`}
          role="group"
          aria-label="Simulation connections"
          className="absolute left-[400px] top-[300px] -translate-x-1/2 -translate-y-1/2"
        >
          <g
            style={{ stroke: "var(--sim-chart-grid)" }}
            strokeWidth={1}
            strokeOpacity={0.14}
            shapeRendering="crispEdges"
          >
            {GRID.lines.map((line, i) => (
              <line key={i} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} />
            ))}
          </g>
          <rect
            x={-half}
            y={-half}
            width={GRID.extent}
            height={GRID.extent}
            fill="none"
            style={{ stroke: "var(--sim-panel-border-strong)" }}
            strokeWidth={8}
          />
          {model.wires.map((wire) => {
            const fromBlock = model.blocks.find(
              (block) => block.id === wire.from,
            );
            const toBlock = model.blocks.find((block) => block.id === wire.to);

            if (!fromBlock || !toBlock) {
              return null;
            }

            const from = positionToPoint(fromBlock, GRID);
            const to = positionToPoint(toBlock, GRID);
            const color = getConnectionColor(wire.id);
            const selected = wire.id === activeWireId;
            const selectWire = () => onSelectWire(wire.id);

            return (
              <g key={wire.id}>
                <path
                  d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`}
                  fill="none"
                  stroke="transparent"
                  strokeWidth={16}
                  vectorEffect="non-scaling-stroke"
                  style={{ pointerEvents: "stroke", cursor: "pointer" }}
                  role="button"
                  tabIndex={0}
                  data-simulation-wire={wire.id}
                  aria-label={`Connection from ${fromBlock.config.name} to ${toBlock.config.name}`}
                  aria-pressed={selected}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectWire();
                  }}
                  onFocus={selectWire}
                  onKeyDown={(event) => {
                    if (event.key === "Delete" || event.key === "Backspace") {
                      event.preventDefault();
                      event.stopPropagation();
                      onDeleteWire?.(wire.id);
                      return;
                    }
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      event.stopPropagation();
                      selectWire();
                    }
                  }}
                />
                <path
                  d={`M ${from.x} ${from.y} L ${to.x} ${to.y}`}
                  fill="none"
                  stroke={selected ? "#EAB308" : color}
                  strokeWidth={selected ? 4 : 3}
                  strokeLinecap="round"
                  opacity={selected ? 1 : 0.9}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
                <polygon
                  points={getArrowHead(from, to)}
                  fill={selected ? "#EAB308" : color}
                  vectorEffect="non-scaling-stroke"
                  pointerEvents="none"
                />
              </g>
            );
          })}
          {pendingPoint && (
            <circle
              cx={pendingPoint.x}
              cy={pendingPoint.y}
              r={14}
              fill="none"
              stroke="#0072B2"
              strokeWidth={2}
              strokeDasharray="4 3"
            />
          )}
          {connectPreview &&
            (() => {
              const fromBlock = model.blocks.find(
                (block) => block.id === connectPreview.fromId,
              );
              if (!fromBlock) {
                return null;
              }
              const from = positionToPoint(fromBlock, GRID);
              return (
                <g pointerEvents="none" aria-hidden="true">
                  <line
                    x1={from.x}
                    y1={from.y}
                    x2={connectPreview.point.x}
                    y2={connectPreview.point.y}
                    stroke="#0072B2"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    vectorEffect="non-scaling-stroke"
                  />
                  <circle
                    cx={connectPreview.point.x}
                    cy={connectPreview.point.y}
                    r={5}
                    fill="#0072B2"
                  />
                </g>
              );
            })()}
        </svg>

      {cursorVisible &&
        (() => {
          const point = positionToPoint(keyboardCursor, GRID);
          return (
            <div
              aria-hidden="true"
              data-keyboard-cursor
              className="pointer-events-none absolute z-0 h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-md border-2 border-dashed border-[var(--sim-accent)]"
              style={{
                left: `${400 + point.x}px`,
                top: `${300 + point.y}px`,
              }}
            />
          );
        })()}

      {model.blocks.map((block, index) => {
        const isDragging = dragPreview?.blockId === block.id;
        const displayedPosition = isDragging ? dragPreview.position : block;
        const point = positionToPoint(displayedPosition, GRID);
        const originPoint = positionToPoint(block, GRID);
        const blockType = getBlockType(block.config);
        const roleColor = BLOCK_TYPE_COLORS[blockType];
        const selected =
          block.id === activeBlockId || block.id === pendingSourceId;
        const machineState = machineStates.get(block.id) ?? "idle";
        const snapshotBuffers =
          snapshotGridState?.buffersByBlock.get(block.id) ?? [];
        const bufferFills = snapshotBuffers.map((buffer) =>
          deriveBufferFill(buffer, block),
        );
        const bufferLevel = bufferFills.reduce(
          (total, fill) => total + fill.level,
          0,
        );
        const blockJobMarkers = jobMarkerDescriptors.filter(
          (descriptor) => descriptor.blockId === block.id,
        );
        const blockAggregate = dayAggregates
          ? getBlockDayAggregate(dayAggregates, playbackTime, block.id)
          : undefined;
        const stockOutCount = blockAggregate?.stockOutCount ?? 0;
        const shortfallSum = blockAggregate?.shortfallSum ?? 0;
        const scrapCount = blockAggregate?.scrapCount ?? 0;
        const goodCount = blockAggregate?.goodCount ?? 0;
        const blockAria = [
          `${block.config.name}, ${machineState}`,
          snapshotBuffers.length > 0
            ? `${bufferLevel} ${bufferLevel === 1 ? "unit" : "units"} buffered`
            : null,
          blockJobMarkers.length > 0
            ? `${blockJobMarkers.length} ${blockJobMarkers.length === 1 ? "job" : "jobs"} here`
            : null,
          stockOutCount > 0
            ? `${stockOutCount} stock-outs, ${shortfallSum} short`
            : null,
          scrapCount > 0 ? `${scrapCount} scrap, ${goodCount} good` : null,
          `at column ${block.column + 1}, row ${block.row + 1}`,
        ]
          .filter((part): part is string => part !== null)
          .join(", ");
        // Status is never color-alone: the shared presentation map gives
        // every state a glyph (badge on the face) plus a label (tooltip,
        // and the existing machineState text in aria-label). Idle keeps
        // the block-type role colors; other states use status tokens.
        const statusKey: StatusPresentationKey =
          machineState === "working"
            ? "busy"
            : machineState === "failed"
              ? "down"
              : machineState === "offline"
                ? "off_shift"
                : machineState === "completed"
                  ? "completed"
                  : "idle";
        const presentation = STATUS_PRESENTATION[statusKey];
        const statusFace: Record<
          StatusPresentationKey,
          { backgroundColor: string; color: string }
        > = {
          idle: {
            backgroundColor: roleColor.background,
            color: roleColor.foreground,
          },
          busy: {
            backgroundColor: "var(--sim-status-busy-bg)",
            color: "var(--sim-status-busy-text)",
          },
          down: {
            backgroundColor: "var(--sim-status-down-bg)",
            color: "var(--sim-status-down-text)",
          },
          off_shift: {
            backgroundColor: "var(--sim-status-off-shift-bg)",
            color: "var(--sim-status-off-shift-text)",
          },
          completed: {
            backgroundColor: "var(--sim-status-completed-bg)",
            color: "var(--sim-status-completed-text)",
          },
          warning: {
            backgroundColor: "var(--sim-status-warning-bg)",
            color: "var(--sim-status-warning-text)",
          },
          error: {
            backgroundColor: "var(--sim-status-error-bg)",
            color: "var(--sim-status-error-text)",
          },
        };
        const statusSolidVar: Record<StatusPresentationKey, string> = {
          idle: "var(--sim-status-idle)",
          busy: "var(--sim-status-busy)",
          down: "var(--sim-status-down)",
          off_shift: "var(--sim-status-off-shift)",
          completed: "var(--sim-status-completed)",
          warning: "var(--sim-status-warning)",
          error: "var(--sim-status-error)",
        };

        return (
          <Fragment key={block.id}>
            {isDragging && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-0 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md border-2 border-dashed border-[var(--sim-text-faint)]"
                style={{
                  left: `${400 + originPoint.x}px`,
                  top: `${300 + originPoint.y}px`,
                }}
              />
            )}
            <Tooltip>
            <TooltipTrigger asChild>
              <button
                ref={(node) => {
                  if (node) {
                    blockRefs.current.set(block.id, node);
                  } else {
                    blockRefs.current.delete(block.id);
                  }
                }}
                data-simulation-block
                data-block-id={block.id}
                data-resource-state={machineState}
                data-buffer-level={
                  snapshotBuffers.length > 0 ? bufferLevel : undefined
                }
                data-job-count={
                  blockJobMarkers.length > 0
                    ? blockJobMarkers.length
                    : undefined
                }
                type="button"
                tabIndex={-1}
                aria-label={blockAria}
                onClick={(event) => {
                  event.stopPropagation();
                  // Tap/click on a block completes the pending connection
                  // (touch parity with the drag/right-click flows).
                  if (interactive && pendingSourceId) {
                    onWireBlock(block.id);
                    return;
                  }
                  onSelectBlock(block.id);
                }}
                onFocus={() => {
                  setKeyboardCursor({ column: block.column, row: block.row });
                  onHoverBlock(block.id);
                }}
                onPointerDown={(event) => startBlockDrag(block.id, event)}
                onPointerMove={moveBlockDrag}
                onPointerUp={finishBlockDrag}
                onPointerCancel={cancelBlockDrag}
                onMouseEnter={() => onHoverBlock(block.id)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  if (interactive) {
                    onWireBlock(block.id);
                  }
                }}
                style={{
                  left: `${400 + point.x}px`,
                  top: `${300 + point.y}px`,
                  borderColor: roleColor.border,
                  backgroundColor: statusFace[statusKey].backgroundColor,
                  color: statusFace[statusKey].color,
                  boxShadow: selected
                    ? `0 0 0 3px ${roleColor.border}40`
                    : machineState === "working"
                      ? "0 0 0 4px var(--sim-status-busy-bg), 0 0 22px var(--sim-status-busy)"
                      : undefined,
                }}
                className={`pointer-events-auto absolute z-[1] flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-md border-2 text-[10px] font-semibold shadow-sm transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-text-primary)] pointer-coarse:before:absolute pointer-coarse:before:-inset-[6px] pointer-coarse:before:content-[''] ${interactive ? "cursor-grab active:cursor-grabbing" : ""} ${dragPreview?.blockId === block.id ? "scale-125 opacity-80" : ""}`}
              >
                {snapshotBuffers.length > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0.5 top-0 text-[6px] leading-none opacity-70"
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                )}
                <span className="tabular-nums text-[9px] leading-none">
                  {snapshotBuffers.length > 0
                    ? bufferLevel
                    : String(index + 1).padStart(2, "0")}
                </span>
                {bufferFills.map((fill, fillIndex) =>
                  fill.percent === undefined ? null : (
                    <span
                      key={`${fill.buffer}|${fill.item}|${fillIndex}`}
                      aria-hidden="true"
                      data-buffer-fill={fill.percent}
                      className="pointer-events-none absolute inset-x-1 h-[2px] overflow-hidden rounded-full bg-[var(--sim-surface-hover)]"
                      style={{ bottom: `${1 + fillIndex * 3}px` }}
                    >
                      <span
                        className="block h-full rounded-full bg-[var(--sim-accent)]"
                        style={{ width: `${fill.percent}%` }}
                      />
                    </span>
                  ),
                )}
                {blockJobMarkers.length > 0 && (
                  <span
                    aria-hidden="true"
                    className="absolute -left-1.5 -top-1.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full border border-[var(--sim-panel-bg)] bg-[var(--sim-accent)] px-0.5 text-[8px] font-bold leading-none text-white shadow-sm"
                  >
                    {blockJobMarkers.length}
                  </span>
                )}
                <span
                  aria-hidden="true"
                  data-status-glyph={statusKey}
                  className="absolute -right-1.5 -top-1.5 flex h-3.5 w-3.5 items-center justify-center rounded-full text-[8px] leading-none text-white shadow-sm"
                  style={{ backgroundColor: statusSolidVar[statusKey] }}
                >
                  {presentation.glyph}
                </span>
                {(stockOutCount > 0 || scrapCount > 0) && (
                  <span className="pointer-events-none absolute bottom-full left-1/2 mb-1 flex -translate-x-1/2 items-center gap-0.5">
                    {stockOutCount > 0 && (
                      <span
                        role="img"
                        aria-label={`${stockOutCount} stock-outs today, ${shortfallSum} ${shortfallSum === 1 ? "unit" : "units"} short`}
                        title={`${stockOutCount} stock-outs today, ${shortfallSum} ${shortfallSum === 1 ? "unit" : "units"} short`}
                        className="flex h-3.5 items-center gap-0.5 rounded-full border border-[var(--sim-status-warning)] bg-[var(--sim-status-warning-bg)] px-1 text-[8px] font-bold leading-none text-[var(--sim-status-warning-text)]"
                      >
                        <PackageMinus aria-hidden="true" size={8} />
                        {stockOutCount}
                      </span>
                    )}
                    {scrapCount > 0 && (
                      <span
                        role="img"
                        aria-label={`${scrapCount} scrap today, ${goodCount} good`}
                        title={`${scrapCount} scrap today, ${goodCount} good`}
                        className="flex h-3.5 items-center gap-0.5 rounded-full border border-[var(--sim-status-error)] bg-[var(--sim-status-error-bg)] px-1 text-[8px] font-bold leading-none text-[var(--sim-status-error-text)]"
                      >
                        <Recycle aria-hidden="true" size={8} />
                        {scrapCount}
                      </span>
                    )}
                  </span>
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p className="font-medium">{block.config.name}</p>
              <p className="text-neutral-300">
                <span aria-hidden="true">{presentation.glyph}</span>{" "}
                {presentation.label}
                {machineState === "working" ? " — processing" : ""}
                {machineState === "failed" ? " — needs repair" : ""}
              </p>
              <p className="text-neutral-300">
                Grid position {block.column + 1}, {block.row + 1}
              </p>
              {bufferFills.map((fill) => (
                <p
                  key={`${fill.buffer}|${fill.item}`}
                  className="text-neutral-300"
                >
                  {fill.buffer}: {fill.item} × {fill.level}
                  {fill.capacity === undefined
                    ? " (synthesized buffer, level only)"
                    : ` / ${fill.capacity} (${Math.round(fill.percent ?? 0)}%)`}
                </p>
              ))}
              {stockOutCount > 0 && (
                <p className="text-neutral-300">
                  <AlertTriangle aria-hidden="true" size={10} /> Stock-outs
                  today: {stockOutCount} ({shortfallSum}{" "}
                  {shortfallSum === 1 ? "unit" : "units"} short)
                </p>
              )}
              {scrapCount > 0 && (
                <p className="text-neutral-300">
                  <Recycle aria-hidden="true" size={10} /> Scrap today:{" "}
                  {scrapCount} ({goodCount} good)
                </p>
              )}
              {blockJobMarkers.length > 0 && (
                <div className="space-y-1">
                  <p className="text-neutral-300">
                    {blockJobMarkers.length}{" "}
                    {blockJobMarkers.length === 1 ? "job" : "jobs"} here:
                  </p>
                  {blockJobMarkers.map((descriptor) => (
                    <p
                      key={`${descriptor.job}|${descriptor.slot}`}
                      className="text-neutral-300"
                    >
                      {descriptor.label}
                    </p>
                  ))}
                </div>
              )}
              {interactive && (
                <p className="mt-1 border-t border-neutral-700 pt-1 text-neutral-300">
                  Left-click to inspect · drag the handle to connect · right-click to connect
                </p>
              )}
            </TooltipContent>
          </Tooltip>
          {interactive && !isDragging && (
            <button
              type="button"
              tabIndex={-1}
              data-connection-handle={block.id}
              aria-label={`Start connection from ${block.config.name}`}
              title="Tap or drag to another block to connect"
              onFocus={() =>
                setKeyboardCursor({ column: block.column, row: block.row })
              }
              onPointerDown={(event) => startConnectDrag(block.id, event)}
              onPointerMove={moveConnectDrag}
              onPointerUp={finishConnectDrag}
              onPointerCancel={cancelConnectDrag}
              onClick={(event) => event.stopPropagation()}
              className="pointer-events-auto absolute z-[2] flex h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 touch-none items-center justify-center rounded-full border-2 border-[var(--sim-accent)] bg-[var(--sim-panel-bg)] shadow-sm transition-transform hover:scale-125 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)] pointer-coarse:before:absolute pointer-coarse:before:-inset-[9px] pointer-coarse:before:content-['']"
              style={{
                left: `${400 + point.x + 16}px`,
                top: `${300 + point.y}px`,
              }}
            >
              <span className="sr-only">Connect</span>
            </button>
          )}
          </Fragment>
        );
      })}
      {!snapshotGridState && workpiecePosition && workpiece && (
        <div
          aria-label={`Workpiece ${workpiece.job}${activeOrder ? ` for order ${activeOrder}` : ""}`}
          data-simulation-workpiece
          className="pointer-events-none absolute z-20 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-pulse items-center justify-center rounded-full border-2 border-[var(--sim-panel-bg)] bg-[var(--sim-accent)] text-[9px] font-bold text-white shadow-lg"
          style={{
            left: `${400 + workpiecePosition.x}px`,
            top: `${300 + workpiecePosition.y}px`,
          }}
        >
          W
        </div>
      )}
      {jobMarkerDescriptors.map((descriptor, markerIndex) => {
        if (!descriptor.blockId) {
          return null;
        }
        const block = model.blocks.find(
          (candidate) => candidate.id === descriptor.blockId,
        );
        if (!block) {
          return null;
        }
        const point = positionToPoint(block, GRID);
        const offset = getMarkerOffset(descriptor.slot);
        return (
          <Tooltip key={`${descriptor.job}|${descriptor.location}|${markerIndex}`}>
            <TooltipTrigger asChild>
              <div
                aria-label={descriptor.label}
                data-simulation-job-marker
                data-job-id={descriptor.job}
                data-order={descriptor.order}
                data-next-step={descriptor.nextStep ?? ""}
                data-quantity={descriptor.quantity}
                data-marker-slot={descriptor.slot}
                className="pointer-events-auto absolute z-20 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 cursor-help items-center justify-center rounded-full border-2 border-[var(--sim-panel-bg)] bg-[var(--sim-accent)] text-[9px] font-bold text-white shadow-lg"
                style={{
                  left: `${400 + point.x + offset.x}px`,
                  top: `${300 + point.y + offset.y}px`,
                }}
              >
                W
              </div>
            </TooltipTrigger>
            <TooltipContent side="top">
              <p className="font-medium">{descriptor.job}</p>
              <p className="text-neutral-300">
                Order {descriptor.orderLabel}
              </p>
              {descriptor.nextStep && (
                <p className="text-neutral-300">
                  Next step {descriptor.nextStep}
                </p>
              )}
              <p className="text-neutral-300">
                Quantity {descriptor.quantity}
              </p>
              <p className="text-neutral-300">At {block.config.name}</p>
            </TooltipContent>
          </Tooltip>
        );
      })}
      </div>

      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className="absolute left-3 top-3 z-10 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] p-1 shadow-sm"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Grid instructions"
              onClick={() => setShowInstructions(true)}
              className="flex h-7 w-7 items-center justify-center rounded text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
            >
              <Info aria-hidden="true" size={16} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Grid instructions</TooltipContent>
        </Tooltip>
      </div>
      {unresolvedReferences.length > 0 && (
        <div
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          className="absolute bottom-3 left-3 z-10 rounded-lg border border-[var(--sim-status-warning)] bg-[var(--sim-status-warning-bg)] p-1 shadow-sm"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                data-unresolved-references={unresolvedReferences.length}
                aria-label={`${unresolvedReferences.length} unresolved snapshot ${
                  unresolvedReferences.length === 1 ? "reference" : "references"
                }: ${unresolvedReferences
                  .map((reference) => reference.label)
                  .join(", ")}`}
                className="flex h-7 items-center gap-1.5 rounded px-1.5 text-[11px] font-medium text-[var(--sim-status-warning-text)] hover:bg-[var(--sim-surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
              >
                <AlertTriangle aria-hidden="true" size={14} />
                {unresolvedReferences.length} unresolved
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p className="font-medium">Outside the current model</p>
              {unresolvedReferences.map((reference, referenceIndex) => (
                <p
                  key={`${reference.kind}|${reference.reference}|${reference.label}|${referenceIndex}`}
                  className="text-neutral-300"
                >
                  {reference.kind === "job" ? "Job" : "Resource"}{" "}
                  {reference.label}
                  {reference.label === reference.reference
                    ? ""
                    : ` — ${reference.reference}`}
                </p>
              ))}
            </TooltipContent>
          </Tooltip>
        </div>
      )}
      <dialog
        ref={instructionsDialogRef}
        aria-labelledby="grid-instructions-title"
        onCancel={() => setShowInstructions(false)}
        onClose={() => setShowInstructions(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            instructionsDialogRef.current?.close();
          }
        }}
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className="fixed inset-0 m-auto max-h-[min(80vh,36rem)] w-[min(32rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] p-0 text-[var(--sim-text-primary)] shadow-2xl backdrop:bg-[var(--sim-overlay-bg)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--sim-panel-border-soft)] px-5 py-4">
          <div>
            <h2
              id="grid-instructions-title"
              className="text-base font-semibold"
            >
              Grid instructions
            </h2>
            <p className="mt-1 text-sm text-[var(--sim-text-muted)]">
              Controls for editing and navigating the simulation.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close grid instructions"
            onClick={() => instructionsDialogRef.current?.close()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--sim-text-muted)] hover:bg-[var(--sim-surface-hover)] hover:text-[var(--sim-text-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="space-y-5 px-5 py-4 text-sm">
          <section aria-labelledby="grid-editing-title">
            <h3 id="grid-editing-title" className="font-medium">
              Editing blocks
            </h3>
            <ul className="mt-2 space-y-1.5 text-[var(--sim-text-secondary)]">
              <li>Left-click an empty cell to place a block.</li>
              <li>Left-click a block or wire to inspect it.</li>
              <li>Drag a block’s round handle onto another block to connect them.</li>
              <li>On touch, tap a block’s round handle, then tap the target block to connect them.</li>
              <li>Right-click a source block, then a destination block to connect them.</li>
              <li>Right-click empty space to cancel a pending connection.</li>
              <li>Click a connection to inspect its direction; its arrow points from source to destination.</li>
              <li>Use the connection inspector to reverse or delete a connection.</li>
              <li>Use the inspector’s move button, then click an empty cell to relocate a block.</li>
              <li>Use the inspector’s trash button to delete a block and its connected wires.</li>
              <li>Press Ctrl+Z (or Cmd+Z on Mac) to undo, and Ctrl+Shift+Z or Ctrl+Y to redo.</li>
            </ul>
          </section>
          <section aria-labelledby="grid-keyboard-title">
            <h3 id="grid-keyboard-title" className="font-medium">
              Keyboard
            </h3>
            <ul className="mt-2 space-y-1.5 text-[var(--sim-text-secondary)]">
              <li>Tab into the grid; arrow keys move the cursor between cells and blocks.</li>
              <li>Enter or Space starts a connection from the focused block; move to another block and press Enter or Space to complete it.</li>
              <li>With a block type armed from the palette, Enter or Space on an empty cell places it.</li>
              <li>Delete or Backspace removes the focused block, or the selected connection.</li>
              <li>In move mode, arrow keys nudge the block one cell.</li>
              <li>Plus and minus zoom; zero resets zoom and position.</li>
            </ul>
          </section>
          <section aria-labelledby="grid-navigation-title">
            <h3 id="grid-navigation-title" className="font-medium">
              Navigating the grid
            </h3>
            <ul className="mt-2 space-y-1.5 text-[var(--sim-text-secondary)]">
              <li>Scroll to zoom; use the buttons in the top-right to zoom or reset.</li>
              <li>Middle-drag or hold Space and left-drag to pan.</li>
              <li>On a coarse pointer (touch), vertical swipes scroll the page; drags that start on a block stay with the block.</li>
            </ul>
          </section>
          <section aria-labelledby="grid-modes-title">
            <h3 id="grid-modes-title" className="font-medium">
              Simulation modes
            </h3>
            <ul className="mt-2 space-y-1.5 text-[var(--sim-text-secondary)]">
              <li>Edit mode enables placing, connecting, moving, and deleting blocks.</li>
              <li>View and Run modes disable editing actions.</li>
            </ul>
          </section>
        </div>
      </dialog>
      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={`absolute right-3 top-3 flex items-center gap-1 rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] p-1 shadow-sm ${
          // The floating inspector overlays the grid's right edge in
          // fullscreen; keep the controls clickable above it.
          expandToFill ? "z-30" : "z-10"
        }`}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => adjustZoom(-1)}
              className="flex h-7 w-7 items-center justify-center rounded text-sm text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
            >
              −
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Zoom out</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Reset zoom"
              onClick={resetCamera}
              className="min-w-12 rounded px-1 text-xs tabular-nums text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
            >
              {Math.round(camera.zoom * 100)}%
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Reset zoom and position
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => adjustZoom(1)}
              className="flex h-7 w-7 items-center justify-center rounded text-sm text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)]"
            >
              +
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Zoom in</TooltipContent>
        </Tooltip>
      </div>
      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={`absolute rounded-lg border border-[var(--sim-panel-border)] bg-[var(--sim-panel-bg)] p-1 shadow-sm ${
          // In fullscreen the floating inspector covers the grid's right
          // edge, so park the toggle in the free top-left corner instead.
          expandToFill ? "left-3 top-3 z-30" : "bottom-3 right-3 z-10"
        }`}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={
                expandToFill ? "Exit full screen grid" : "Enter full screen grid"
              }
              onClick={onToggleFullscreen}
              className="flex h-7 w-7 items-center justify-center rounded text-[var(--sim-text-secondary)] hover:bg-[var(--sim-surface-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--sim-accent)]"
            >
              {expandToFill ? (
                <Minimize aria-hidden="true" size={16} />
              ) : (
                <Maximize aria-hidden="true" size={16} />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side={expandToFill ? "bottom" : "left"}>
            {expandToFill ? "Exit full screen" : "Full screen grid"}
          </TooltipContent>
        </Tooltip>
      </div>
      {dragPreview && (
        <div
          ref={trashRef}
          aria-hidden="true"
          className={`pointer-events-none absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border-2 px-4 py-2 text-xs font-semibold shadow-lg transition-all ${
            dragOverTrash
              ? "scale-110 border-[var(--sim-status-error)] bg-[var(--sim-status-error)] text-white"
              : "border-dashed border-[var(--sim-status-error)] bg-[var(--sim-panel-bg)] text-[var(--sim-status-error-text)]"
          }`}
        >
          <Trash2 aria-hidden="true" size={16} />
          <span>
            {dragOverTrash ? "Release to delete" : "Drop here to delete"}
          </span>
        </div>
      )}
    </div>
  );
}
