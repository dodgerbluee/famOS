import { useLayoutEffect, useMemo, useRef } from 'react';
import type { View } from './model';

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
  gradient.addColorStop(0, lamp ? '#fffadc' : glow ? '#ffda9d' : '#00000000');
  gradient.addColorStop(1, lamp || glow ? '#ffac5400' : '#00000070');
  return gradient;
}

// Profiles contain geometry and colors only. Never insert uploaded markup into the DOM.
export function Floor({
  view,
  active,
  lights,
  select,
}: {
  view: View;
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
    function paint() {
      const scale = Math.min(window.devicePixelRatio, 2);
      el.width = Math.max(1, Math.round(el.clientWidth * scale));
      el.height = Math.max(1, Math.round(el.clientHeight * scale));
      ctx.setTransform(el.width / w, 0, 0, el.height / h, (-x * el.width) / w, (-y * el.height) / h);
      for (const { id, path, source, fill, kind, stroke, weight } of shapes) {
        const on = lit[id] === '1';
        if ((kind === 'glow' && !on) || (kind === 'highlight' && id !== active)) continue;
        const selected = view.flat && kind === 'surface' && active === id;
        if (fill !== 'none') {
          ctx.fillStyle = selected ? '#a97445' : paintColor(ctx, fill, source);
          ctx.fill(path);
          if (!view.flat && !on && /^#[a-f\d]{6}$/i.test(fill)) {
            ctx.fillStyle = '#090b1a69';
            ctx.fill(path);
          }
        }
        if (stroke) {
          ctx.strokeStyle = stroke;
          ctx.lineWidth = weight;
          ctx.stroke(path);
        }
      }
    }
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, shapes, lit, view.flat, w, h, x, y]);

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
