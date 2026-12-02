export const RIVER_BASE_COLUMNS = 6;
const RIVER_ROWS = 3;
const RIVER_BASE_CAPACITY = RIVER_ROWS * RIVER_BASE_COLUMNS;

export function getRiverColumns(discardCount: number): number {
  return Math.max(RIVER_BASE_COLUMNS, Math.ceil(discardCount / RIVER_ROWS));
}

export function getRiverCell(index: number): { row: number; column: number } {
  if (index < RIVER_BASE_CAPACITY) {
    return { row: Math.floor(index / RIVER_BASE_COLUMNS), column: index % RIVER_BASE_COLUMNS };
  }

  const overflow = index - RIVER_BASE_CAPACITY;
  return {
    row: overflow % RIVER_ROWS,
    column: RIVER_BASE_COLUMNS + Math.floor(overflow / RIVER_ROWS),
  };
}
