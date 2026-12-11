import { GRID_CELLS_PER_AXIS, type GridPosition } from "@orbit/sim-view";

export type GridDirection = "left" | "right" | "up" | "down";

export interface GridKeyContext {
  /** The keyboard cursor is over a placed block. */
  hasBlockAtCursor: boolean;
  /** The editor is in move mode (`movingBlockId` is set). */
  movingBlock: boolean;
  /** A palette block type is armed for placement. */
  placementArmed: boolean;
  /** A connection is selected in the inspector. */
  hasSelectedWire: boolean;
  /** Ctrl, Meta, or Alt is held; those combinations belong to the editor. */
  withModifier: boolean;
}

export type GridKeyAction =
  | { type: "move-cursor"; direction: GridDirection }
  | { type: "nudge"; direction: GridDirection }
  | { type: "connect" }
  | { type: "place" }
  | { type: "delete-block" }
  | { type: "delete-wire" }
  | { type: "zoom"; direction: 1 | -1 }
  | { type: "zoom-reset" };

const DIRECTIONS: Record<string, GridDirection> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

const ZOOM_IN_KEYS = new Set(["+", "="]);
const ZOOM_OUT_KEYS = new Set(["-", "_"]);

export function directionForArrowKey(key: string): GridDirection | null {
  return DIRECTIONS[key] ?? null;
}

/**
 * One-cell keyboard step, clamped to the 128x128 grid. Clamping (rather
 * than wrapping) keeps a block at the edge from jumping across the map
 * when the user nudges it; an unchanged position is a no-op in the model.
 */
export function offsetGridPosition(
  position: GridPosition,
  direction: GridDirection,
  cells = 1,
): GridPosition {
  const deltaColumn =
    direction === "left" ? -cells : direction === "right" ? cells : 0;
  const deltaRow =
    direction === "up" ? -cells : direction === "down" ? cells : 0;
  const clamp = (value: number) =>
    Math.min(GRID_CELLS_PER_AXIS - 1, Math.max(0, value));
  return {
    column: clamp(position.column + deltaColumn),
    row: clamp(position.row + deltaRow),
  };
}

/**
 * Nearest placed block strictly in an arrow's direction. Keyboard
 * navigation jumps block to block (10-cell demo gaps should not cost ten
 * presses), while the caller keeps single-cell cursor movement for empty
 * cells when it falls through to `offsetGridPosition`.
 */
export function findBlockInDirection<T extends GridPosition & { id: string }>(
  blocks: readonly T[],
  from: GridPosition,
  direction: GridDirection,
): T | null {
  let best: T | null = null;
  let bestPrimary = Number.POSITIVE_INFINITY;
  let bestPerpendicular = Number.POSITIVE_INFINITY;

  for (const block of blocks) {
    let primary: number;
    let perpendicular: number;
    switch (direction) {
      case "right":
        primary = block.column - from.column;
        perpendicular = Math.abs(block.row - from.row);
        break;
      case "left":
        primary = from.column - block.column;
        perpendicular = Math.abs(block.row - from.row);
        break;
      case "down":
        primary = block.row - from.row;
        perpendicular = Math.abs(block.column - from.column);
        break;
      case "up":
        primary = from.row - block.row;
        perpendicular = Math.abs(block.column - from.column);
        break;
    }
    if (primary <= 0) {
      continue;
    }
    const better =
      primary < bestPrimary ||
      (primary === bestPrimary &&
        (perpendicular < bestPerpendicular ||
          (perpendicular === bestPerpendicular &&
            best !== null &&
            block.id < best.id)));
    if (better) {
      best = block;
      bestPrimary = primary;
      bestPerpendicular = perpendicular;
    }
  }

  return best;
}

/**
 * Pure keymap for the grid's application region. The component owns the
 * side effects; this table keeps the documented shortcut map and the
 * behavior in one testable place.
 */
export function resolveGridKeyAction(
  key: string,
  context: GridKeyContext,
): GridKeyAction | null {
  if (context.withModifier) {
    return null;
  }

  const direction = directionForArrowKey(key);
  if (direction) {
    return context.movingBlock
      ? { type: "nudge", direction }
      : { type: "move-cursor", direction };
  }

  if (key === "Enter" || key === " ") {
    if (context.hasBlockAtCursor) {
      return { type: "connect" };
    }
    return context.placementArmed ? { type: "place" } : null;
  }

  if (key === "Delete" || key === "Backspace") {
    if (context.hasBlockAtCursor) {
      return { type: "delete-block" };
    }
    return context.hasSelectedWire ? { type: "delete-wire" } : null;
  }

  if (ZOOM_IN_KEYS.has(key)) {
    return { type: "zoom", direction: 1 };
  }
  if (ZOOM_OUT_KEYS.has(key)) {
    return { type: "zoom", direction: -1 };
  }
  if (key === "0") {
    return { type: "zoom-reset" };
  }

  return null;
}
