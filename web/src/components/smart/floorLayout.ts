import type { View } from './model';

// Evaluate separating lines from horizontal (stacked) to vertical (side by side).
// The two models can share transparent corners without sharing a hit target.
const normals = Array.from({ length: 37 }, (_, i) => {
  const angle = (i * Math.PI) / 72;
  return { x: Math.sin(angle), y: Math.cos(angle) };
});
const cache = new WeakMap<View, ReturnType<typeof measure>>();

function measure(view: View) {
  const [left, top, w, h] = view.bounds;
  const points: number[][] = [];
  for (const [, path] of view.shapes) {
    // Exported polygons use absolute coordinates. Relative lamp arcs are decorative.
    if (path.includes('a')) continue;
    const values = path.match(/-?[\d.]+(?:e[+-]?\d+)?/gi)?.map(Number) ?? [];
    for (let i = 0; i + 1 < values.length; i += 2) {
      const x = values[i] - left,
        y = values[i + 1] - top;
      if (x >= 0 && x <= w && y >= 0 && y <= h) points.push([x, y]);
    }
  }
  if (!points.length) points.push([0, 0], [w, h], [0, h], [w, 0]);
  const bounds = normals.map(({ x, y }) => {
    let min = Infinity,
      max = -Infinity;
    for (const [a, b] of points) {
      const d = a * x - b * y;
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    return { min, max };
  });
  const l = bounds.at(-1)!.min,
    r = bounds.at(-1)!.max;
  const t = -bounds[0].max,
    b = -bounds[0].min;
  return { l, r, t, b, width: r - l, height: b - t, bounds };
}

function footprint(view: View) {
  const existing = cache.get(view);
  if (existing) return existing;
  const result = measure(view);
  cache.set(view, result);
  return result;
}

export function fitFloor(view: View, width: number, height: number) {
  const a = footprint(view);
  if (width <= 32 || height <= 32 || !a.width || !a.height) return;
  const scale = Math.min((width - 32) / a.width, (height - 32) / a.height);
  return {
    left: (width - (a.l + a.r) * scale) / 2,
    top: (height - (a.t + a.b) * scale) / 2,
    width: view.bounds[2] * scale,
  };
}

export function floorLayout(views: View[], width: number, height: number) {
  if (views.length !== 2 || width < 60 || height < 60) return;
  const [a, b] = views.map(footprint);
  if (!a.width || !b.width || !a.height || !b.height) return;
  const pad = width < 600 ? 8 : 9;
  const w = width - pad * 2,
    h = height - pad * 2;
  const gap = width < 600 ? 18 : 24;
  // Keep top-down plans close to the same scale so the larger floor gets more space.
  const relative = views[0].flat
    ? views[0].portrait
      ? 1.08
      : 0.96
    : Math.min(1.65, Math.max(0.97, 1.92 - (width / height) * 0.62));
  let limit = 0,
    axis = 0;
  normals.forEach(({ x, y }, i) => {
    const first = a.bounds[i].max - a.l * x + a.b * y;
    const second = b.r * x - b.t * y - b.bounds[i].min;
    const scale = (w * x + h * y - gap) / (first + relative * second);
    if (scale > limit) {
      limit = scale;
      axis = i;
    }
  });
  const s = Math.min(limit, w / a.width, h / a.height, w / b.width / relative, h / b.height / relative);
  const u = s * relative;
  const dx = Math.max(0, (w - a.width * s - b.width * u - gap) / 2);
  const dy = Math.max(0, (h - a.height * s - b.height * u - gap) / 2);
  // On wide stages the top-down plans can sit side by side. Pull them toward
  // the center vertically without compromising the separating line.
  const inset =
    views[0].flat && axis === normals.length - 1 ? Math.min(h - a.height * s, h - b.height * u) * 0.31 : 0;
  const first = {
    left: pad + dx - a.l * s,
    top: height - pad - dy - inset - a.b * s,
    width: views[0].bounds[2] * s,
  };
  const second = {
    left: width - pad - dx - b.r * u,
    top: pad + dy + inset - b.t * u,
    width: views[1].bounds[2] * u,
  };
  const { x, y } = normals[axis];
  const cut = b.bounds[axis].min * u - gap / 2;
  const line = (pos: number) => (pos * x - cut) / Math.max(y, 0.0001);
  const clip =
    axis === normals.length - 1
      ? `inset(0 0 0 ${cut}px)`
      : `polygon(0 0,100% 0,100% ${line(second.width)}px,0 ${line(0)}px)`;
  return [
    { ...first, '--floor-clip': 'none' },
    { ...second, '--floor-clip': clip },
  ];
}
