import { useEffect, useState } from 'react';
import { Dialog } from '../ui/Dialog';

interface PhotoViewerProps {
  photos: { url: string; reason: string }[];
  startIndex: number;
  onClose: () => void;
}

export function PhotoViewer({ photos, startIndex, onClose }: PhotoViewerProps) {
  const [index, setIndex] = useState(startIndex);
  const last = photos.length - 1;
  const photo = photos[index];

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') setIndex((current) => Math.max(0, current - 1));
      else if (event.key === 'ArrowRight') setIndex((current) => Math.min(last, current + 1));
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [last]);

  return (
    <Dialog title={photo.reason} onClose={onClose} className="hz-photo-dialog">
      <img src={photo.url} alt={photo.reason} className="mx-auto max-h-[70vh] max-w-full rounded-card object-contain" />
      <div className="mt-3 flex items-center justify-between">
        <button type="button" className="hz-button" disabled={index === 0} onClick={() => setIndex(index - 1)}>‹ Newer</button>
        <p className="text-sm text-ink-muted" aria-live="polite">{index + 1} of {photos.length}</p>
        <button type="button" className="hz-button" disabled={index === last} onClick={() => setIndex(index + 1)}>Older ›</button>
      </div>
    </Dialog>
  );
}
