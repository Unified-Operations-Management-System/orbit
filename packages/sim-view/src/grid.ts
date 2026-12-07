const CELL_SIZE = 32;
export const GRID_CELLS_PER_AXIS = 128;

export interface GridLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface Grid {
  cellSize: number;
  extent: number;
  lines: GridLine[];
}

export interface GridPosition {
  column: number;
  row: number;
}

export interface GridPoint {
  x: number;
  y: number;
}

export function createGrid(): Grid {
  const extent = CELL_SIZE * GRID_CELLS_PER_AXIS;
  const half = extent / 2;
  const lines: GridLine[] = [];

  for (let i = 0; i <= GRID_CELLS_PER_AXIS; i++) {
    const offset = -half + i * CELL_SIZE;
    lines.push({ x1: offset, y1: -half, x2: offset, y2: half });
    lines.push({ x1: -half, y1: offset, x2: half, y2: offset });
  }

  return { cellSize: CELL_SIZE, extent, lines };
}

export function positionToPoint(
  position: GridPosition,
  grid: Grid = createGrid(),
): GridPoint {
  return {
    x: -grid.extent / 2 + position.column * grid.cellSize + grid.cellSize / 2,
    y: -grid.extent / 2 + position.row * grid.cellSize + grid.cellSize / 2,
  };
}

export function pointToPosition(
  point: GridPoint,
  grid: Grid = createGrid(),
): GridPosition | undefined {
  const column = Math.floor((point.x + grid.extent / 2) / grid.cellSize);
  const row = Math.floor((point.y + grid.extent / 2) / grid.cellSize);

  if (
    column < 0 ||
    column >= grid.extent / grid.cellSize ||
    row < 0 ||
    row >= grid.extent / grid.cellSize
  ) {
    return undefined;
  }

  return { column, row };
}
