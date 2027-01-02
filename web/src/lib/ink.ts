export type Point = { x: number; y: number };
export type Stroke = { points: Point[]; color: string; width: number; erase?: boolean; ratio?: number };

/** The pens. Each is a bright line on the dark page and a deep one on the light page. */
export const PENS = [
  ['Warm', '#ffd9a3'], ['Red', '#ff8677'], ['Blue', '#8fd0ff'], ['Green', '#a8e6b0'], ['Purple', '#cdb0ff'],
] as const;

export function parseStrokes(raw: string): Stroke[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** Keeps the color of a line but makes sure it can be seen: older notes were drawn in dark ink on cream paper. */
export function visibleInk(color: string, theme: 'dark' | 'light') {
  const parts = hsl(color);
  if (!parts) return color;
  const [hue, saturation, lightness] = parts;
  const shown = theme === 'dark' ? Math.max(lightness, 72) : Math.min(lightness, 36);
  return `hsl(${hue} ${saturation}% ${shown}%)`;
}

function hsl(color: string): [number, number, number] | null {
  const written = /^hsl\((\d+) (\d+)% (\d+)%\)$/.exec(color);
  if (written) return [Number(written[1]), Number(written[2]), Number(written[3])];
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color);
  if (!hex) return null;
  const [r, g, b] = hex.slice(1).map((part) => parseInt(part, 16) / 255);
  const high = Math.max(r, g, b);
  const low = Math.min(r, g, b);
  const spread = high - low;
  const light = (high + low) / 2;
  const hue = spread === 0 ? 0 : high === r ? ((g - b) / spread + 6) % 6 : high === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
  const saturation = spread === 0 ? 0 : spread / (1 - Math.abs(2 * light - 1));
  return [Math.round(hue * 60), Math.round(saturation * 100), Math.round(light * 100)];
}

/**
 * Where a drawing goes on a page of this size. It keeps the shape it was drawn
 * in, so a drawing from the wall is not squeezed on a phone. Older drawings do
 * not say their shape and fill the page.
 */
export function drawingBox(strokes: Stroke[], width: number, height: number) {
  const ratio = strokes.find((stroke) => stroke.ratio)?.ratio;
  if (!ratio || !width || !height) return { x: 0, y: 0, width, height };
  const fits = Math.min(width, height * ratio);
  return { x: (width - fits) / 2, y: (height - fits / ratio) / 2, width: fits, height: fits / ratio };
}
