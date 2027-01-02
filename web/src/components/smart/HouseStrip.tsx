import type { Photo } from './model';
import { sceneImage } from './daylight';

/** The ways through the house: outside, each room with a photo, and the floor plan. */
export function HouseStrip({ photos, names, lights, daylight, here, hasPlan, onOutside, onRoom, onPlan }: {
  photos: Photo[];
  names: string[];
  lights: boolean[];
  daylight: boolean;
  /** The room in view, or where else we are. */
  here: number | 'outside' | 'plan';
  hasPlan: boolean;
  onOutside: () => void;
  onRoom: (room: number) => void;
  onPlan: () => void;
}) {
  const stop = (key: string, label: string, current: boolean, go: () => void, photo?: Photo, lit = false) => (
    <button key={key} type="button" aria-current={current ? 'true' : undefined} onClick={go}>
      {photo
        ? <img src={sceneImage(photo, daylight)} alt="" decoding="async" />
        : <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M3 3h18v18H3zM12 3v8m0 4v6m0-11h4m5 0h-1M3 14h5" /></svg>}
      <span>{lit && <i aria-hidden="true" />}{label}{lit && <span className="sr-only">, lights on</span>}</span>
    </button>
  );
  const outside = photos.find((photo) => photo.room == null);
  return (
    <nav className="house-strip" aria-label="Around the house">
      {outside && stop('outside', 'Outside', here === 'outside', onOutside, outside)}
      {photos.map((photo) => photo.room != null && names[photo.room]
        ? stop(`room-${photo.room}`, names[photo.room], here === photo.room, () => onRoom(photo.room!), photo, lights[photo.room])
        : null)}
      {hasPlan && stop('plan', 'Floor plan', here === 'plan', onPlan)}
    </nav>
  );
}
