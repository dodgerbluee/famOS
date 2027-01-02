import { api, type CameraEvent } from '../../api/client';
import { useQuery } from '../../lib/query';
import { LoadError } from '../ui/States';

/** What the cameras saw last, newest first. */
export function EventTimeline({ limit = 20, onSelect }: { limit?: number; onSelect: (camera: string) => void }) {
  const path = `/api/cameras/events?limit=${limit}`;
  const { data: events, error, refetch } = useQuery<CameraEvent[]>(path, () => api.get(path), { refetchInterval: 60_000 });

  if (error && !events) return <LoadError what="recent events" onRetry={refetch} />;
  if (!events) return <p role="status" className="text-sm text-ink-muted">Loading events…</p>;
  if (events.length === 0) return <p className="text-sm text-ink-muted">No recent events</p>;

  return (
    <ul className="camera-events">
      {events.map((event) => (
        <li key={event.id}>
          <button type="button" onClick={() => onSelect(event.camera)}>
            {event.thumbnailUrl && <img src={event.thumbnailUrl} alt="" loading="lazy" />}
            <span>
              <b>{event.label.replace(/_/g, ' ')}</b>
              <small>{event.camera.replace(/_/g, ' ')}</small>
            </span>
            <time dateTime={new Date(event.start_time * 1000).toISOString()}>{formatTimeAgo(event.start_time * 1000)}</time>
          </button>
        </li>
      ))}
    </ul>
  );
}

function formatTimeAgo(at: number): string {
  const minutes = Math.floor((Date.now() - at) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}
