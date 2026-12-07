import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import {
  BLOCK_TYPE_COLORS,
  createGrid,
  getBlockType,
  getGridPosition,
  positionToPoint,
  SimulationState,
  type GridPosition,
  type GridPoint,
  type SimulationEvent,
  type SimulationModel,
} from "@orbit/sim-view";
import { Info, Maximize, Minimize, Trash2, X } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../ui/tooltip";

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
  expandToFill?: boolean;
  onToggleFullscreen(): void;
  onPlace(position: GridPosition): void;
  onMoveBlock(blockId: string, position: GridPosition): void;
  onWireBlock(blockId: string): void;
  onDeleteBlock(blockId: string): void;
  onSelectBlock(blockId: string): void;
  onSelectWire(wireId: string): void;
  onHoverBlock(blockId: string): void;
  onCancelWire(): void;
}

interface BlockDrag {
  blockId: string;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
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
  onPlace,
  onMoveBlock,
  onWireBlock,
  onDeleteBlock,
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
  const spaceHeld = useRef(false);
  const suppressClick = useRef(false);
  const [dragPreview, setDragPreview] = useState<{
    blockId: string;
    position: GridPosition;
  } | null>(null);
  const [dragOverTrash, setDragOverTrash] = useState(false);
  const [camera, setCamera] = useState<Camera>({
    zoom: 1,
    panX: 0,
    panY: 0,
  });
  const [showInstructions, setShowInstructions] = useState(false);
  const instructionsDialogRef = useRef<HTMLDialogElement>(null);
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
    model.blocks.find(
      (block) => block.id === reference || block.config.name === reference,
    );
  let workpiece: Workpiece | null = null;
  let activeOrder: string | null = null;

  for (const event of playbackEvents) {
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

  function handleContextMenu(event: MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    if (pendingSourceId) {
      onCancelWire();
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
      className={`relative h-full touch-none overflow-hidden rounded-lg border border-neutral-300 bg-white ${
        expandToFill
          ? "w-full max-w-none aspect-auto"
          : "w-auto max-w-[calc(100%-304px)] shrink-0 aspect-[4/3] max-h-[600px]"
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
            stroke="#64748B"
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
            stroke="#334155"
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
                  aria-label={`Connection from ${fromBlock.config.name} to ${toBlock.config.name}`}
                  aria-pressed={selected}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectWire();
                  }}
                  onKeyDown={(event) => {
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
        </svg>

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
        const stateColor = {
          idle: "bg-white text-neutral-800",
          working: "bg-amber-300 text-amber-950",
          completed: "bg-emerald-100 text-emerald-900",
          failed: "bg-red-100 text-red-900",
          offline: "bg-neutral-200 text-neutral-500",
        }[machineState];

        return (
          <Fragment key={block.id}>
            {isDragging && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute z-0 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md border-2 border-dashed border-neutral-400"
                style={{
                  left: `${400 + originPoint.x}px`,
                  top: `${300 + originPoint.y}px`,
                }}
              />
            )}
            <Tooltip>
            <TooltipTrigger asChild>
              <button
                data-simulation-block
                data-resource-state={machineState}
                type="button"
                aria-label={`${block.config.name}, ${machineState}, at column ${block.column + 1}, row ${block.row + 1}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectBlock(block.id);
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
                  backgroundColor:
                    machineState === "idle"
                      ? roleColor.background
                      : undefined,
                  color:
                    machineState === "idle"
                      ? roleColor.foreground
                      : undefined,
                  boxShadow: selected
                    ? `0 0 0 3px ${roleColor.border}40`
                    : machineState === "working"
                      ? "0 0 0 4px #fbbf2466, 0 0 22px #f59e0b"
                      : undefined,
                }}
                className={`pointer-events-auto absolute z-[1] flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md border-2 text-[10px] font-semibold shadow-sm transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900 ${interactive ? "cursor-grab active:cursor-grabbing" : ""} ${dragPreview?.blockId === block.id ? "scale-125 opacity-80" : ""} ${stateColor}`}
              >
                {String(index + 1).padStart(2, "0")}
              </button>
            </TooltipTrigger>
            <TooltipContent side="right">
              <p className="font-medium">{block.config.name}</p>
              <p className="text-neutral-300">
                {machineState === "working"
                  ? "Processing"
                  : machineState === "completed"
                    ? "Step complete"
                    : machineState === "failed"
                      ? "Needs repair"
                      : machineState === "offline"
                        ? "Off shift"
                        : "Idle"}
              </p>
              <p className="text-neutral-300">
                Grid position {block.column + 1}, {block.row + 1}
              </p>
              {interactive && (
                <p className="mt-1 border-t border-neutral-700 pt-1 text-neutral-300">
                  Left-click to inspect · right-click to connect
                </p>
              )}
            </TooltipContent>
          </Tooltip>
          </Fragment>
        );
      })}
      {workpiecePosition && workpiece && (
        <div
          aria-label={`Workpiece ${workpiece.job}${activeOrder ? ` for order ${activeOrder}` : ""}`}
          data-simulation-workpiece
          className="pointer-events-none absolute z-20 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 animate-pulse items-center justify-center rounded-full border-2 border-white bg-indigo-600 text-[9px] font-bold text-white shadow-lg"
          style={{
            left: `${400 + workpiecePosition.x}px`,
            top: `${300 + workpiecePosition.y}px`,
          }}
        >
          W
        </div>
      )}
      </div>

      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className="absolute left-3 top-3 z-10 rounded-lg border border-neutral-200 bg-white/95 p-1 shadow-sm"
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label="Grid instructions"
              onClick={() => setShowInstructions(true)}
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
            >
              <Info aria-hidden="true" size={16} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Grid instructions</TooltipContent>
        </Tooltip>
      </div>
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
        className="fixed inset-0 m-auto max-h-[min(80vh,36rem)] w-[min(32rem,calc(100%-2rem))] overflow-y-auto rounded-xl border border-neutral-200 bg-white p-0 text-neutral-900 shadow-2xl backdrop:bg-neutral-950/40"
      >
        <div className="flex items-start justify-between gap-4 border-b border-neutral-100 px-5 py-4">
          <div>
            <h2
              id="grid-instructions-title"
              className="text-base font-semibold"
            >
              Grid instructions
            </h2>
            <p className="mt-1 text-sm text-neutral-500">
              Controls for editing and navigating the simulation.
            </p>
          </div>
          <button
            type="button"
            aria-label="Close grid instructions"
            onClick={() => instructionsDialogRef.current?.close()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-100 hover:text-neutral-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
          >
            <X aria-hidden="true" size={16} />
          </button>
        </div>
        <div className="space-y-5 px-5 py-4 text-sm">
          <section aria-labelledby="grid-editing-title">
            <h3 id="grid-editing-title" className="font-medium">
              Editing blocks
            </h3>
            <ul className="mt-2 space-y-1.5 text-neutral-600">
              <li>Left-click an empty cell to place a block.</li>
              <li>Left-click a block or wire to inspect it.</li>
              <li>Right-click a source block, then a destination block to connect them.</li>
              <li>Right-click empty space to cancel a pending connection.</li>
              <li>Click a connection to inspect its direction; its arrow points from source to destination.</li>
              <li>Use the connection inspector to reverse or delete a connection.</li>
              <li>Use the inspector’s move button, then click an empty cell to relocate a block.</li>
              <li>Use the inspector’s trash button to delete a block and its connected wires.</li>
              <li>Press Ctrl+Z (or Cmd+Z on Mac) to undo the last block placement or deletion.</li>
            </ul>
          </section>
          <section aria-labelledby="grid-navigation-title">
            <h3 id="grid-navigation-title" className="font-medium">
              Navigating the grid
            </h3>
            <ul className="mt-2 space-y-1.5 text-neutral-600">
              <li>Scroll to zoom; use the buttons in the top-right to zoom or reset.</li>
              <li>Middle-drag or hold Space and left-drag to pan.</li>
            </ul>
          </section>
          <section aria-labelledby="grid-modes-title">
            <h3 id="grid-modes-title" className="font-medium">
              Simulation modes
            </h3>
            <ul className="mt-2 space-y-1.5 text-neutral-600">
              <li>Edit mode enables placing, connecting, moving, and deleting blocks.</li>
              <li>View and Run modes disable editing actions.</li>
            </ul>
          </section>
        </div>
      </dialog>
      <div
        onClick={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        className={`absolute right-3 top-3 flex items-center gap-1 rounded-lg border border-neutral-200 bg-white/95 p-1 shadow-sm ${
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
              className="flex h-7 w-7 items-center justify-center rounded text-sm text-neutral-700 hover:bg-neutral-100"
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
              className="min-w-12 rounded px-1 text-xs tabular-nums text-neutral-600 hover:bg-neutral-100"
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
              className="flex h-7 w-7 items-center justify-center rounded text-sm text-neutral-700 hover:bg-neutral-100"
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
        className={`absolute rounded-lg border border-neutral-200 bg-white/95 p-1 shadow-sm ${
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
              className="flex h-7 w-7 items-center justify-center rounded text-neutral-700 hover:bg-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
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
              ? "scale-110 border-red-600 bg-red-600 text-white"
              : "border-dashed border-red-400 bg-white/95 text-red-700"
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
