import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';

const PREVIEW_SIZE = 300;
const OUTPUT_SIZE = 256;
const MAX_ZOOM = 6;

export function AvatarPhotoPicker({ children, onCropped }: { children: ReactNode; onCropped: (file: File) => Promise<void> | void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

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
        setImage(selected);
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
      setImage(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save photo.');
    } finally {
      setSaving(false);
    }
  }

  const close = () => {
    if (!saving) setImage(null);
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
        <AvatarCropModal imageSrc={image.src} imageEl={image} onUpload={save} onClose={close} uploading={saving} error={error} />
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

interface CropModalProps {
  imageSrc: string;
  imageEl: HTMLImageElement;
  onUpload: (blob: Blob) => Promise<void>;
  onClose: () => void;
  uploading: boolean;
  error: string;
}

function AvatarCropModal({ imageSrc, imageEl, onUpload, onClose, uploading, error }: CropModalProps) {
  const [{ zoom, pan }, setTransform] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<(Point & { id: number }) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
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
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-label="Adjust photo" aria-modal="true" className="bg-surface rounded-2xl w-full max-w-sm max-h-full overflow-y-auto p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-text-bright">Adjust Photo</h3>
          <button type="button" onClick={onClose} disabled={uploading} aria-label="Close photo editor" className="text-text-dim text-2xl leading-none min-w-[44px] min-h-[44px] flex items-center justify-center">×</button>
        </div>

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
            <label htmlFor={zoomId} className="text-sm text-text-dim font-medium">Zoom</label>
            <span className="text-sm text-primary font-semibold">{Math.round(zoom * 100)}%</span>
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
            className="w-full accent-primary"
          />
          <p className="text-text-dim text-xs mt-1">Drag to reposition. Scroll or slide to zoom.</p>
        </div>

        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <div className="flex gap-2">
          <button
            type="button"
            onClick={handleSave}
            disabled={uploading}
            className="flex-1 bg-accent-green text-bg font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50"
          >
            {uploading ? 'Uploading...' : 'Save Avatar'}
          </button>
          <button type="button" onClick={onClose} disabled={uploading} className="px-4 py-3 rounded-xl text-text-dim font-medium min-h-[48px]">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
