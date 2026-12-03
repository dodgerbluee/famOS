export interface GridCardConfig {
  id: string;
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
}

export interface DashboardLayout {
  cards: GridCardConfig[];
  mode: 'fill' | 'scroll';
  totalRows: number;
  version: number;
}

const GRID_GRANULARITY = 4;

export const GRID_COLS = 6 * GRID_GRANULARITY;
export const DEFAULT_TOTAL_ROWS = 5 * GRID_GRANULARITY;
export const SCROLL_ROW_HEIGHT = 45;

/**
 * The dashboard gap is defined once in CSS (`--dashboard-gap`, see index.css)
 * and read back as a number for drag math, so the rendered gap and the drag
 * step can never disagree. This fallback is only used before the property can
 * be read (no DOM).
 */
export const GRID_GAP_VAR = '--dashboard-gap';
export const GRID_GAP_FALLBACK = 16;

/**
 * A `fill` dashboard needs this much vertical space to stay readable. When the
 * available height is smaller, the same layout renders with scroll row sizing
 * for that session only — the saved preference is never changed.
 */
export const MIN_FILL_HEIGHT = 720;

/** Read the shared gap custom property, in pixels, from an element's cascade. */
export function readGridGap(el?: Element | null): number {
  const target = el ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target || typeof getComputedStyle !== 'function') return GRID_GAP_FALLBACK;
  const value = Number.parseFloat(getComputedStyle(target).getPropertyValue(GRID_GAP_VAR));
  return Number.isFinite(value) && value >= 0 ? value : GRID_GAP_FALLBACK;
}

export const CARD_MIN_SIZES: Record<string, { minCol: number; minRow: number }> = {
  briefing: { minCol: 1, minRow: 1 },
  'day-calendar': { minCol: 1, minRow: 1 },
  'week-calendar': { minCol: 1, minRow: 1 },
  'month-calendar': { minCol: 1, minRow: 1 },
  chores: { minCol: 1, minRow: 1 },
  tasks: { minCol: 1, minRow: 1 },
  services: { minCol: 1, minRow: 1 },
  media: { minCol: 1, minRow: 1 },
  'sanders-cash': { minCol: 1, minRow: 1 },
  weather: { minCol: 1, minRow: 1 },
  notes: { minCol: 2, minRow: 2 },
  countdowns: { minCol: 2, minRow: 2 },
  timers: { minCol: 2, minRow: 2 },
};

export const SIMPLE_KIOSK_LAYOUT: DashboardLayout = {
  mode: 'fill',
  totalRows: DEFAULT_TOTAL_ROWS,
  version: GRID_GRANULARITY,
  cards: [
    { id: 'briefing', col: 1, row: 1, colSpan: 24, rowSpan: 4 },
    { id: 'day-calendar', col: 1, row: 5, colSpan: 12, rowSpan: 12 },
    { id: 'chores', col: 13, row: 5, colSpan: 11, rowSpan: 8 },
    { id: 'sanders-cash', col: 13, row: 13, colSpan: 11, rowSpan: 4 },
    { id: 'weather', col: 1, row: 17, colSpan: 24, rowSpan: 4 },
  ],
};

export const DEFAULT_GRID_LAYOUT: DashboardLayout = {
  mode: 'fill',
  totalRows: 29,
  version: GRID_GRANULARITY,
  cards: [
    { id: 'briefing', col: 1, row: 1, colSpan: 18, rowSpan: 5 },
    { id: 'weather', col: 19, row: 1, colSpan: 6, rowSpan: 5 },
    { id: 'day-calendar', col: 1, row: 6, colSpan: 24, rowSpan: 4 },
    { id: 'week-calendar', col: 1, row: 10, colSpan: 24, rowSpan: 4 },
    { id: 'chores', col: 1, row: 14, colSpan: 9, rowSpan: 8 },
    { id: 'sanders-cash', col: 10, row: 14, colSpan: 5, rowSpan: 8 },
    { id: 'countdowns', col: 15, row: 14, colSpan: 5, rowSpan: 4 },
    { id: 'timers', col: 20, row: 14, colSpan: 5, rowSpan: 4 },
    { id: 'notes', col: 15, row: 18, colSpan: 10, rowSpan: 4 },
    { id: 'month-calendar', col: 1, row: 22, colSpan: 12, rowSpan: 8 },
    { id: 'services', col: 13, row: 22, colSpan: 6, rowSpan: 8 },
    { id: 'media', col: 19, row: 22, colSpan: 6, rowSpan: 8 },
  ],
};

interface OldCardConfig {
  id: string;
  colSpan: number;
}

export function migrateLayout(raw: unknown): DashboardLayout | null {
  if (!raw || typeof raw !== 'object') return null;

  if (Array.isArray(raw)) {
    if (raw.length === 0) return null;
    const first = raw[0] as Record<string, unknown>;
    if ('col' in first && 'row' in first) {
      return scaleLegacyLayout({ cards: raw as GridCardConfig[], mode: 'scroll', totalRows: 5, version: 1 });
    }
    return migrateOldFormat(raw as OldCardConfig[]);
  }

  const obj = raw as Record<string, unknown>;
  if ('cards' in obj && Array.isArray(obj.cards)) {
    const layout = obj as unknown as DashboardLayout;
    if (layout.version === GRID_GRANULARITY) {
      if (layout.cards.some((c) => c.colSpan <= 0 || c.rowSpan <= 0 || c.col < 1 || c.row < 1 || c.col + c.colSpan - 1 > GRID_COLS)) {
        return null;
      }
      return layout;
    }
    return scaleLegacyLayout(layout);
  }

  return null;
}

const DEFAULT_ROW_SPANS: Record<string, number> = {
  'day-calendar': 8,
  'week-calendar': 8,
  'month-calendar': 8,
  chores: 8,
  'sanders-cash': 8,
};

function migrateOldFormat(old: OldCardConfig[]): DashboardLayout {
  const cards: GridCardConfig[] = [];
  let curRow = 1;
  let curCol = 1;

  for (const c of old) {
    const newColSpan = Math.min(c.colSpan * GRID_GRANULARITY, GRID_COLS);
    const rowSpan = DEFAULT_ROW_SPANS[c.id] || 1;
    if (curCol + newColSpan - 1 > GRID_COLS) {
      curRow++;
      curCol = 1;
    }
    cards.push({
      id: c.id,
      col: curCol,
      row: curRow,
      colSpan: newColSpan,
      rowSpan,
    });
    curCol += newColSpan;
    if (curCol > GRID_COLS) {
      curRow++;
      curCol = 1;
    }
  }

  return { cards, mode: 'scroll', totalRows: DEFAULT_TOTAL_ROWS, version: GRID_GRANULARITY };
}

function scaleLegacyLayout(layout: DashboardLayout): DashboardLayout {
  const oldVersion = layout.version || 1;
  const scale = GRID_GRANULARITY / oldVersion;
  return {
    cards: layout.cards.map((card) => ({
      ...card,
      col: (card.col - 1) * scale + 1,
      row: (card.row - 1) * scale + 1,
      colSpan: card.colSpan * scale,
      rowSpan: card.rowSpan * scale,
    })),
    mode: layout.mode || 'scroll',
    totalRows: (layout.totalRows || 5 * oldVersion) * scale,
    version: GRID_GRANULARITY,
  };
}

export function rectsOverlap(a: GridCardConfig, b: GridCardConfig): boolean {
  return !(
    a.col + a.colSpan <= b.col ||
    b.col + b.colSpan <= a.col ||
    a.row + a.rowSpan <= b.row ||
    b.row + b.rowSpan <= a.row
  );
}

export function hasCollision(card: GridCardConfig, others: GridCardConfig[]): boolean {
  return others.some((o) => o.id !== card.id && rectsOverlap(card, o));
}

export function isInBounds(card: GridCardConfig, maxRows?: number): boolean {
  if (card.col < 1 || card.row < 1) return false;
  if (card.col + card.colSpan - 1 > GRID_COLS) return false;
  if (maxRows && card.row + card.rowSpan - 1 > maxRows) return false;
  return true;
}

export function findEmptySlot(
  cards: GridCardConfig[],
  colSpan: number,
  rowSpan: number,
): { col: number; row: number } {
  // Existing dashboards can already extend beyond the original 20-row
  // canvas. Searching only those first rows caused newly introduced cards to
  // fall back into occupied space and visually cover the Home dashboard.
  const lastOccupiedRow = computeMaxRow(cards);
  const searchThrough = Math.max(DEFAULT_TOTAL_ROWS, lastOccupiedRow + rowSpan);
  for (let r = 1; r <= searchThrough; r++) {
    for (let c = 1; c <= GRID_COLS - colSpan + 1; c++) {
      const candidate: GridCardConfig = { id: '__test', col: c, row: r, colSpan, rowSpan };
      if (!hasCollision(candidate, cards)) {
        return { col: c, row: r };
      }
    }
  }
  return { col: 1, row: lastOccupiedRow + 1 };
}

export function computeMaxRow(cards: GridCardConfig[]): number {
  let max = 0;
  for (const c of cards) {
    max = Math.max(max, c.row + c.rowSpan - 1);
  }
  return max;
}

export function computeCellDimensions(
  containerWidth: number,
  containerHeight: number,
  mode: 'fill' | 'scroll',
  totalRows: number,
  gap: number,
) {
  const cellWidth = (containerWidth - (GRID_COLS - 1) * gap) / GRID_COLS;
  const cellHeight =
    mode === 'fill'
      ? (containerHeight - (totalRows - 1) * gap) / totalRows
      : SCROLL_ROW_HEIGHT;
  return { cellWidth, cellHeight };
}

/**
 * Effective mode used for both rendering and drag math. A saved `fill`
 * preference falls back to scroll row sizing when the dashboard area is too
 * short; that fallback is never written back to the saved layout.
 */
export function resolveRenderMode(mode: 'fill' | 'scroll', availableHeight: number): 'fill' | 'scroll' {
  if (mode !== 'fill') return 'scroll';
  if (availableHeight > 0 && availableHeight < MIN_FILL_HEIGHT) return 'scroll';
  return 'fill';
}

export function pointerToGrid(
  x: number,
  y: number,
  containerRect: DOMRect,
  cellWidth: number,
  cellHeight: number,
  gap: number,
): { col: number; row: number } {
  const relX = x - containerRect.left;
  const relY = y - containerRect.top;
  const col = Math.max(1, Math.min(GRID_COLS, Math.round(relX / (cellWidth + gap)) + 1));
  const row = Math.max(1, Math.round(relY / (cellHeight + gap)) + 1);
  return { col, row };
}
