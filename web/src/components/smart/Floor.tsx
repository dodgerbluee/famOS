import { useLayoutEffect, useMemo, useRef } from 'react';
import type { View } from './model';

import sideURL from './model-y.webp';
import frontURL from './model-y-portrait.webp';

const side = new Image();
side.src = sideURL;
const front = new Image();
front.src = frontURL;

function paintColor(ctx: CanvasRenderingContext2D, fill: string, path: string) {
  const lamp = fill === 'url(#lamp)';
  const glow = fill === 'url(#glow)';
  if (!lamp && !glow && fill !== 'url(#shade)') return fill;
  // The exporter encodes room quads with four corners and lamps as circular arcs.
  const points = path.match(/-?[0-9.]+/g)?.map(Number) ?? [];
  const xs = [points[0], points[2], points[4], points[6]];
  const ys = [points[1], points[3], points[5], points[7]];
  const radius = lamp
    ? points[2]
    : Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) / 2;
  const cx = lamp ? points[0] + radius : (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = lamp ? points[1] : (Math.min(...ys) + Math.max(...ys)) / 2;
  if (!Number.isFinite(cx + cy + radius) || radius <= 0) return 'transparent';
  const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
  gradient.addColorStop(0, lamp ? '#fffadc' : glow ? '#ffda9d94' : '#00000000');
  gradient.addColorStop(1, lamp || glow ? '#ffac5400' : '#00000070');
  return gradient;
}

// The perspective image is for the cutaway. Draw the roof along the bay in plan view.
function overheadVehicle(ctx: CanvasRenderingContext2D, portrait: boolean) {
  if (portrait) ctx.rotate(Math.PI / 2);
  const panel = (path: string, color: string) => {
    ctx.fillStyle = color;
    ctx.fill(new Path2D(path));
  };
  panel('M-7.6 -2Q-7.5 -3.1 -5 -3.1H4Q7.8 -3.1 7.8 -1.4V1.4Q7.8 3.1 4 3.1H-5Q-7.5 3.1 -7.6 2Z', '#f3f5fa');
  ctx.shadowColor = 'transparent';
  panel('M-6.1 -2.3Q-1 -3 3.9 -2.4Q5.4 0 3.9 2.4Q-1 3 -6.1 2.3Q-6.8 0 -6.1 -2.3Z', '#182433');
  panel('M-3.8 -2.25H2Q2.6 0 2 2.25H-3.8Q-4.3 0 -3.8 -2.25Z', '#354654');
  panel('M2.4 -2.25L3.8 -2.1Q5 0 3.8 2.1L2.4 2.25Q3 0 2.4 -2.25Z', '#506577');
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(1, side);
    panel('M2.5 3L1.8 3.55Q2.8 3.85 3 3Z', '#e3e7ed');
    panel('M5.3 2.65L7.25 1.6Q7.3 2.65 5.3 2.65Z', '#536170');
    panel('M-7.4 1.1L-7.4 2.1L-6 2.8L-7 2Z', '#c64440');
    ctx.restore();
  }
}

// Profiles contain geometry and colors only. Never insert uploaded markup into the DOM.
export function Floor({
  view,
  holiday,
  home,
  active,
  lights,
  select,
}: {
  view: View;
  holiday: string;
  home: boolean;
  active: number;
  lights: boolean[];
  select: (id: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [x, y, w, h] = view.bounds;
  const shapes = useMemo(
    () =>
      view.shapes.map(([id, path, fill, kind, stroke, weight]) => ({
        id,
        path: new Path2D(path),
        source: path,
        fill,
        kind,
        stroke,
        weight,
      })),
    [view],
  );
  const lit = lights.map(Number).join('');
  useLayoutEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    const vehicle = view.portrait ? front : side;
    function paint() {
      const scale = Math.min(window.devicePixelRatio, 2);
      el.width = Math.max(1, Math.round(el.clientWidth * scale));
      el.height = Math.max(1, Math.round(el.clientHeight * scale));
      ctx.setTransform(el.width / w, 0, 0, el.height / h, (-x * el.width) / w, (-y * el.height) / h);
      for (const { id, path, source, fill, kind, stroke, weight } of shapes) {
        if (kind === 'model-y') {
          if (home && (view.flat || vehicle.naturalWidth)) {
            const [cx, cy] = source.slice(1).split(',').map(Number);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.shadowColor = '#08070990';
            ctx.shadowBlur = (el.width / w) * 0.36;
            ctx.shadowOffsetY = (el.height / h) * 0.19;
            if (view.flat) overheadVehicle(ctx, view.portrait);
            else {
              // Each camera has its own projection. Register the tire contact points
              // to the garage floor relative to the model's center marker.
              if (view.portrait) ctx.drawImage(vehicle, -5.64, -9.1, 10.4, 17.3);
              else ctx.drawImage(vehicle, -8.92, -6.14, 19.25, 12.05);
            }
            ctx.restore();
          }
          continue;
        }
        const on = lit[id] === '1';
        if ((kind === 'glow' && !on) || (kind === 'highlight' && id !== active)) continue;
        const selected = view.flat && kind === 'surface' && active === id;
        if (fill !== 'none') {
          ctx.fillStyle = selected ? '#a97445' : paintColor(ctx, fill, source);
          ctx.fill(path);
          if (!view.flat && !on && /^#[a-f\d]{6}$/i.test(fill)) {
            ctx.fillStyle = '#090b1a45';
            ctx.fill(path);
          }
        }
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = weight;
          ctx.stroke(path);
        }
      }
      if (holiday.includes('1')) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.setLineDash([0.01, 1.05]);
        ctx.shadowColor = '#ffe3ac';
        ctx.shadowBlur = 6 * scale;
        ctx.strokeStyle = '#fffbea';
        ctx.lineWidth = Math.max(0.26, (2.1 * w) / el.clientWidth);
        for (const s of shapes) if (s.kind === 'surface' && holiday[s.id] === '1') ctx.stroke(s.path);
        ctx.restore();
      }
    }
    vehicle.addEventListener('load', paint);
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    return () => {
      observer.disconnect();
      vehicle.removeEventListener('load', paint);
    };
  }, [holiday, home, active, shapes, lit, view.flat, view.portrait, w, h, x, y]);

  return (
    <canvas
      ref={canvas}
      aria-label="Floor plan"
      onClick={(e) => {
        const el = e.currentTarget;
        const rect = el.getBoundingClientRect();
        const ctx = el.getContext('2d')!;
        const hit = shapes.findLast((s) =>
          ctx.isPointInPath(
            s.path,
            ((e.clientX - rect.left) * el.width) / rect.width,
            ((e.clientY - rect.top) * el.height) / rect.height,
          ),
        );
        if (hit) select(hit.id);
      }}
    />
  );
}
