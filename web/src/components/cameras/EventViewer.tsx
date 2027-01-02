import { useState } from 'react';
import type { CameraEvent } from '../../api/client';
import { formatDate, useTimezone } from '../../lib/timezone';
import { Dialog } from '../ui/Dialog';

/** What one camera recorded when it saw something. */
export function EventViewer({ event, onLive, onClose }: { event: CameraEvent; onLive: () => void; onClose: () => void }) {
  const timezone = useTimezone();
  const [video, setVideo] = useState<'loading' | 'playing' | 'missing'>(event.has_clip ? 'loading' : 'missing');
  const [noPicture, setNoPicture] = useState(false);
  const path = `/api/cameras/events/${encodeURIComponent(event.id)}`;
  const seconds = event.end_time ? Math.max(1, Math.round(event.end_time - event.start_time)) : 0;
  const what = event.label.replace(/_/g, ' ');

  return (
    <Dialog
      title={`${what.charAt(0).toUpperCase()}${what.slice(1)} at ${event.camera.replace(/_/g, ' ')}`}
      description={`${formatDate(new Date(event.start_time * 1000), timezone, { weekday: 'long', hour: 'numeric', minute: '2-digit', second: '2-digit' })}${seconds ? ` · ${seconds} seconds` : ' · still going on'}`}
      size="wide"
      onClose={onClose}
    >
      <div className="event-viewer">
        {video !== 'playing' && !noPicture && <img src={`${path}/snapshot`} alt={`${what} seen by the camera`} onError={() => setNoPicture(true)} />}
        {video !== 'missing' && <video src={`${path}/clip`} controls={video === 'playing'} autoPlay muted playsInline onPlaying={() => setVideo('playing')} onError={() => setVideo('missing')} />}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <p role="status" className="text-sm text-ink-muted">
          {video === 'loading' ? 'Loading the recording…' : video === 'missing' ? (noPicture ? 'Frigate no longer has this recording.' : 'There is no recording of this event, only the picture.') : ''}
        </p>
        <button type="button" className="hz-button" onClick={onLive}>Watch live</button>
      </div>
    </Dialog>
  );
}
