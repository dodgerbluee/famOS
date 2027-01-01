import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

const PREVIEW_SIZE = 300;
const OUTPUT_SIZE = 256;
const MAX_ZOOM = 6;

/** Chooses a photo and crops it in the form that it is part of. */
export function AvatarPhotoPicker({ children, onCropped, onAdjusting }: { children: ReactNode; onCropped: (file: File) => Promise<void> | void; /** One was chosen, and not used or cancelled yet. */ onAdjusting?: (now: boolean) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const adjust = (next: HTMLImageElement | null) => {
    setImage(next);
    onAdjusting?.(Boolean(next));
  };

  function selectPhoto(file: File) {
    setError('');
    if (file.size > 10 * 1024 * 1024) {
      setError('Choose a photo smaller than 10 MB.');
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => setError('Could not read this photo. Try a JPEG or PNG.');
    reader.onload = async () => {
      if (typeof reader.result !== 'string') return;
      const selected = new Image();
      selected.src = reader.result;
      try {
        await selected.decode();
        adjust(selected);
      } catch {
        setError('Could not read this photo. Try a JPEG or PNG.');
      }
    };
    reader.readAsDataURL(file);
  }

  async function save(blob: Blob) {
    setSaving(true);
    setError('');
    try {
      await onCropped(new File([blob], 'avatar.jpg', { type: 'image/jpeg' }));
      adjust(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save photo.');
    } finally {
      setSaving(false);
    }
  }

  const close = () => {
    if (!saving) adjust(null);
  };

  return (
    <>
      <input ref={inputRef} type="file" accept="image/*" className="hidden" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) selectPhoto(file);
        event.currentTarget.value = '';
      }} />
      <button type="button" onClick={() => inputRef.current?.click()} aria-label="Choose photo" className="group relative shrink-0 rounded-full">
        {children}
        <span className="absolute inset-0 grid place-items-center rounded-full bg-black/45 text-xs font-medium text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">Photo</span>
      </button>
      {image ? (
        <AvatarCrop imageSrc={image.src} imageEl={image} onUpload={save} onClose={close} uploading={saving} error={error} />
      ) : error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </>
  );
}

interface Point {
  x: number;
  y: number;
}

interface PreviewRect extends Point {
  width: number;
  height: number;
}

function cropImageToBlob(image: HTMLImageElement, crop: PreviewRect, frame: PreviewRect): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_SIZE;
  canvas.height = OUTPUT_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);

  const sourceScaleX = image.naturalWidth / frame.width;
  const sourceScaleY = image.naturalHeight / frame.height;
  ctx.drawImage(
    image,
    (crop.x - frame.x) * sourceScaleX,
    (crop.y - frame.y) * sourceScaleY,
    crop.width * sourceScaleX,
    crop.height * sourceScaleY,
    0, 0, OUTPUT_SIZE, OUTPUT_SIZE,
  );
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

function previewPercent(value: number) {
  return `${(value / PREVIEW_SIZE) * 100}%`;
}

function previewStyle(rect: PreviewRect) {
  return {
    left: previewPercent(rect.x),
    top: previewPercent(rect.y),
    width: previewPercent(rect.width),
    height: previewPercent(rect.height),
  };
}

interface CropProps {
  imageSrc: string;
  imageEl: HTMLImageElement;
  onUpload: (blob: Blob) => Promise<void>;
  onClose: () => void;
  uploading: boolean;
  error: string;
}

function AvatarCrop({ imageSrc, imageEl, onUpload, onClose, uploading, error }: CropProps) {
  const [{ zoom, pan }, setTransform] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<(Point & { id: number }) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { panel.current?.focus(); panel.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const zoomId = useId();

  const fit = PREVIEW_SIZE / Math.max(imageEl.naturalWidth, imageEl.naturalHeight);
  const fittedWidth = imageEl.naturalWidth * fit;
  const fittedHeight = imageEl.naturalHeight * fit;
  const cropSize = Math.min(fittedWidth, fittedHeight);
  const cropStart = (PREVIEW_SIZE - cropSize) / 2;
  const crop = { x: cropStart, y: cropStart, width: cropSize, height: cropSize };

  const constrainPan = useCallback((position: Point, scale: number) => {
    const limitX = (fittedWidth * scale - cropSize) / 2;
    const limitY = (fittedHeight * scale - cropSize) / 2;
    return {
      x: Math.max(-limitX, Math.min(position.x, limitX)),
      y: Math.max(-limitY, Math.min(position.y, limitY)),
    };
  }, [cropSize, fittedHeight, fittedWidth]);

  const adjustZoom = useCallback((resolveZoom: (current: number) => number) => {
    setTransform((previous) => {
      const nextZoom = Math.max(1, Math.min(MAX_ZOOM, resolveZoom(previous.zoom)));
      const ratio = nextZoom / previous.zoom;
      const nextPan = constrainPan({ x: previous.pan.x * ratio, y: previous.pan.y * ratio }, nextZoom);
      return { zoom: nextZoom, pan: nextPan };
    });
  }, [constrainPan]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1);
      adjustZoom((current) => current - pixels * 0.002);
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [adjustZoom]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || pointer.current) return;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const previous = pointer.current;
    if (!previous || previous.id !== event.pointerId) return;
    if (event.buttons === 0) {
      handlePointerUp(event);
      return;
    }
    const scale = PREVIEW_SIZE / event.currentTarget.getBoundingClientRect().width;
    const dx = (event.clientX - previous.x) * scale;
    const dy = (event.clientY - previous.y) * scale;
    pointer.current = { id: previous.id, x: event.clientX, y: event.clientY };
    setTransform(({ pan, zoom }) => ({
      zoom,
      pan: constrainPan({ x: pan.x + dx, y: pan.y + dy }, zoom),
    }));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    setDragging(false);
  };

  const width = fittedWidth * zoom;
  const height = fittedHeight * zoom;
  const frame = {
    x: (PREVIEW_SIZE - width) / 2 + pan.x,
    y: (PREVIEW_SIZE - height) / 2 + pan.y,
    width,
    height,
  };

  const handleSave = async () => {
    const blob = await cropImageToBlob(imageEl, crop, frame);
    if (blob) await onUpload(blob);
  };

  return (
    <div ref={panel} role="group" aria-label="Adjust photo" tabIndex={-1} className="w-full space-y-4 rounded-card border border-border-subtle p-4 outline-none">
        <div
          ref={containerRef}
          className="relative mx-auto aspect-square max-w-full touch-none select-none overflow-hidden rounded-xl bg-black/30"
          style={{ width: PREVIEW_SIZE, cursor: dragging ? 'grabbing' : 'grab' }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={(event) => {
            if (event.buttons === 0) handlePointerUp(event);
          }}
        >
          <img
            src={imageSrc}
            alt="Crop preview"
            draggable={false}
            className="pointer-events-none absolute max-w-none"
            style={previewStyle(frame)}
          />
          <div
            className="absolute rounded-full pointer-events-none"
            style={{
              ...previewStyle(crop),
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
              border: '2px solid rgba(255,255,255,0.7)',
            }}
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={zoomId} className="text-sm text-ink-muted font-medium">Zoom</label>
            <span className="text-sm text-brand font-semibold">{Math.round(zoom * 100)}%</span>
          </div>
          <input
            type="range"
            id={zoomId}
            min={1}
            max={MAX_ZOOM}
            step={0.05}
            value={zoom}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              adjustZoom(() => value);
            }}
            className="w-full accent-brand"
          />
          <p className="text-ink-muted text-xs mt-1">Drag to reposition. Scroll or slide to zoom.</p>
        </div>

        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <div className="hz-dialog-actions">
          <button type="button" onClick={onClose} disabled={uploading} className="hz-button">Cancel photo</button>
          <button type="button" onClick={handleSave} disabled={uploading} className="hz-button hz-button--primary">{uploading ? 'Uploading…' : 'Use photo'}</button>
        </div>
    </div>
  );
}
