import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { PENS, drawingBox, parseStrokes, visibleInk, type Point, type Stroke } from '../../lib/ink';
import { useTheme } from '../../lib/theme';

function PenColorWheel({ onColor, onClose }: { onColor: (color: string) => void; onClose: () => void }) {
  const [hue, setHue] = useState(0);
  const [saturation, setSaturation] = useState(100);
  const [lightness, setLightness] = useState(70);

  function update(h: number, s: number, l: number) {
    setHue(h);
    setSaturation(s);
    setLightness(l);
    onColor(`hsl(${h} ${s}% ${l}%)`);
  }

  const choose = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left - rect.width / 2) / (rect.width / 2);
    const y = (event.clientY - rect.top - rect.height / 2) / (rect.height / 2);
    const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    update(Math.round(angle) % 360, Math.round(Math.min(1, Math.hypot(x, y)) * 100), lightness);
  };

  const angle = hue * Math.PI / 180;
  return (
    <div role="group" aria-label="Custom pen color" className="note-wheel">
      <div className="flex items-center justify-between gap-2">
        <b className="text-sm text-ink">Pen color</b>
        <button type="button" onClick={onClose} aria-label="Close color picker" className="grid size-11 place-items-center rounded-control text-ink-muted hover:bg-panel-hover">×</button>
      </div>
      <div aria-hidden="true" className="note-color-wheel relative mx-auto size-28 touch-none rounded-full" style={{ '--wheel-lightness': `${lightness}%` } as CSSProperties}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); choose(event); }}
        onPointerMove={(event) => { if (event.buttons === 1) choose(event); }}>
        <i className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_black]" style={{
          left: `${50 + Math.sin(angle) * saturation * 0.48}%`, top: `${50 - Math.cos(angle) * saturation * 0.48}%`,
        }} />
      </div>
      <label className="block text-xs text-ink-muted">Hue<input className="block w-full accent-brand" type="range" min="0" max="359" value={hue} onChange={(event) => update(Number(event.target.value), saturation, lightness)} /></label>
      <label className="block text-xs text-ink-muted">Saturation<input className="block w-full accent-brand" type="range" min="0" max="100" value={saturation} onChange={(event) => update(hue, Number(event.target.value), lightness)} /></label>
      <label className="block text-xs text-ink-muted">Lightness<input className="block w-full accent-brand" type="range" min="0" max="100" value={lightness} onChange={(event) => update(hue, saturation, Number(event.target.value))} /></label>
    </div>
  );
}

/** The part of a note to draw on, with its pens under it. */
export function DrawingPad({ value, disabled, onChange, children }: {
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  /** What else goes in the row of pens. */
  children?: ReactNode;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useMemo(() => parseStrokes(value), [value]);
  const { shown: theme } = useTheme();
  const [color, setColor] = useState<string>(PENS[0][1]);
  const [eraser, setEraser] = useState(false);
  const [eraserSize, setEraserSize] = useState(28);
  const [penSize, setPenSize] = useState(4);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cursor, setCursor] = useState<Point | null>(null);
  const active = useRef<Stroke | null>(null);
  const custom = !PENS.some(([, pen]) => pen === color);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const { width, height } = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const box = drawingBox(strokes, width, height);
      for (const stroke of strokes) {
        if (stroke.points.length < 1) continue;
        ctx.save();
        ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
        ctx.strokeStyle = visibleInk(stroke.color, theme);
        ctx.lineWidth = stroke.width;
        if (theme === 'dark' && !stroke.erase) {
          ctx.shadowColor = 'rgb(255 159 64 / 0.6)';
          ctx.shadowBlur = 9 * ratio;
        }
        ctx.beginPath();
        stroke.points.forEach((point, index) => {
          const x = box.x + point.x * box.width;
          const y = box.y + point.y * box.height;
          if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        if (stroke.points.length === 1) ctx.lineTo(box.x + stroke.points[0].x * box.width + 0.1, box.y + stroke.points[0].y * box.height + 0.1);
        ctx.stroke();
        ctx.restore();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [strokes, theme]);

  const at = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, rect };
  };
  const pointFor = (event: PointerEvent<HTMLCanvasElement>): Point => {
    const { x, y, rect } = at(event);
    const box = drawingBox(strokes, rect.width, rect.height);
    return { x: (x - box.x) / box.width, y: (y - box.y) / box.height };
  };

  const finish = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!active.current) return;
    active.current.points.push(pointFor(event));
    const next = [...strokes, active.current];
    active.current = null;
    onChange(JSON.stringify(next));
  };

  const size = eraser ? eraserSize : penSize;
  return (
    <div className="note-drawing" inert={disabled}>
      <div className="note-page">
        {eraser && cursor && <span className="pointer-events-none absolute z-10 rounded-full border-2 border-ink/60 bg-ink/10" style={{ width: eraserSize, height: eraserSize, left: cursor.x - eraserSize / 2, top: cursor.y - eraserSize / 2 }} />}
        <canvas
          ref={canvasRef}
          role="img"
          aria-label="Drawing"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const { x, y, rect } = at(event);
            setCursor({ x, y });
            setPickerOpen(false);
            active.current = { points: [pointFor(event)], color, width: size, erase: eraser, ...(strokes.length ? {} : { ratio: rect.width / rect.height }) };
          }}
          onPointerMove={(event) => {
            const { x, y, rect } = at(event);
            setCursor({ x, y });
            if (!active.current) return;
            const next = pointFor(event);
            const previous = active.current.points[active.current.points.length - 1];
            active.current.points.push(next);
            const ctx = event.currentTarget.getContext('2d');
            if (!ctx) return;
            const box = drawingBox(strokes, rect.width, rect.height);
            ctx.save();
            ctx.globalCompositeOperation = active.current.erase ? 'destination-out' : 'source-over';
            ctx.strokeStyle = visibleInk(active.current.color, theme);
            ctx.lineWidth = active.current.width;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(box.x + previous.x * box.width, box.y + previous.y * box.height);
            ctx.lineTo(box.x + next.x * box.width, box.y + next.y * box.height);
            ctx.stroke();
            ctx.restore();
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
          onPointerEnter={(event) => { const { x, y } = at(event); setCursor({ x, y }); }}
          onPointerLeave={() => { if (!active.current) setCursor(null); }}
        />
      </div>
      <div className="note-tools">
        {!disabled && <div className="note-pens">
          {PENS.map(([name, pen]) => (
            <button key={pen} type="button" aria-label={`${name} pen`} aria-pressed={color === pen && !eraser} onClick={() => { setColor(pen); setEraser(false); setPickerOpen(false); }} style={{ '--pen': visibleInk(pen, theme) } as CSSProperties} />
          ))}
          <button type="button" className="note-color-wheel" aria-label="Another color" aria-expanded={pickerOpen} aria-pressed={custom && !eraser} onClick={() => { setEraser(false); setPickerOpen(!pickerOpen); }} />
          <button type="button" className="hz-button" aria-pressed={eraser} onClick={() => { setEraser(!eraser); setPickerOpen(false); }}>Eraser</button>
          <button type="button" className="hz-button" disabled={!strokes.length} onClick={() => onChange(JSON.stringify(strokes.slice(0, -1)))}>Undo</button>
          <input aria-label={eraser ? 'Eraser size' : 'Pen size'} type="range" min={eraser ? 8 : 1} max={eraser ? 64 : 24} value={size} onChange={(event) => (eraser ? setEraserSize : setPenSize)(Number(event.target.value))} className="horizon-range" style={{ '--range-progress': `${(size - (eraser ? 8 : 1)) / (eraser ? 56 : 23) * 100}%` } as CSSProperties} />
          {pickerOpen && <PenColorWheel onColor={setColor} onClose={() => setPickerOpen(false)} />}
        </div>}
        {children}
      </div>
    </div>
  );
}
