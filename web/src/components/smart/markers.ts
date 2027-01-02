import type { Entity, Settings, View } from './model';

export const markerKinds = { camera: 'Camera', nanit: 'Nanit camera', sound: 'Nanit Sound + Light' };
export type Kind = keyof typeof markerKinds;
export interface Marker {
  scene: string;
  room?: string;
  volume?: string;
  x: number;
  y: number;
  kind: Kind;
  label: string;
  camera: string;
  light: string;
  sound: string;
  shared: boolean;
}

export function markersIn(scene: string, bindings: Settings['bindings']) {
  const result: { key: string; marker: Marker }[] = [];
  for (const [key, raw] of Object.entries(bindings)) {
    if (!key.startsWith('marker:')) continue;
    try {
      const marker = JSON.parse(raw) as Marker;
      if (
        marker.scene === scene &&
        Number.isFinite(marker.x) &&
        Number.isFinite(marker.y) &&
        Object.hasOwn(markerKinds, marker.kind) &&
        typeof marker.label === 'string'
      )
        result.push({ key, marker });
    } catch {
      continue;
    }
  }
  return result;
}

// Use the first room surface as a common coordinate frame across the plan's
// four projections. Photo markers always use image-relative percentages.
export function markerFrame(view?: View) {
  const path = view?.shapes.find((s) => s[3] === 'surface')?.[1];
  const p = path?.match(/-?[0-9.]+(?:e[+-]?\d+)?/gi)?.map(Number);
  if (!view || !p || p.length < 6) return;
  const [l, t, w, h] = view.bounds;
  const x = ((p[0] - l) * 100) / w,
    y = ((p[1] - t) * 100) / h;
  const a = ((p[2] - p[0]) * 100) / w,
    b = ((p[3] - p[1]) * 100) / h,
    c = ((p[4] - p[0]) * 100) / w,
    d = ((p[5] - p[1]) * 100) / h;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 0.00001) return;
  return {
    store: (u: number, v: number) => ({
      x: ((u - x) * d - (v - y) * c) / det,
      y: ((v - y) * a - (u - x) * b) / det,
    }),
    display: (u: number, v: number) => ({ x: x + a * u + c * v, y: y + b * u + d * v }),
  };
}

export function soundControl(d: Entity) {
  if (!d.id.startsWith('media_player.')) return d;
  return {
    ...d,
    state: d.state === 'playing' ? 'on' : ['paused', 'idle'].includes(d.state) ? 'off' : d.state,
  };
}

export function volumePercent(e?: Entity) {
  if (!e || ['unknown', 'unavailable'].includes(e.state)) return;
  const value = e.id.startsWith('media_player.')
    ? (e.volume ?? NaN) * 100
    : e.state.trim()
      ? Number(e.state)
      : NaN;
  if (Number.isFinite(value) && value >= 0 && value <= 100) return Math.round(value);
}

export function roomAtPoint(view: View, x: number, y: number) {
  const [left, top, w, h] = view.bounds;
  const ctx = document.createElement('canvas').getContext('2d')!;
  return view.shapes.findLast(
    (s) =>
      s[3] === 'surface' && ctx.isPointInPath(new Path2D(s[1]), left + (x * w) / 100, top + (y * h) / 100),
  )?.[0];
}

/** How far down something stands in a picture, kept clear of the menus over its edges. */
export const withinView = (y: number, edge = '0px') => `clamp(var(--above, ${edge}), ${y}%, 100% - var(--below, ${edge}))`;
