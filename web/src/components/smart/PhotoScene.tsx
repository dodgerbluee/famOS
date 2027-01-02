import type { ReactNode } from 'react';
import { sceneImage } from './daylight';
import { withinView } from './markers';
import { isOn, type Entity, type Photo } from './model';
import type { laundryReadings } from './readings';

export type SceneFixture = NonNullable<Photo['devices']>[number] & {
  entity?: Entity;
  appliance?: ReturnType<typeof laundryReadings>[number];
};

/** A photo of the house or a room, with its lights and appliances where they really are. */
export function PhotoScene({
  photo,
  daylight,
  dim,
  garland,
  onEnter,
  fixtures,
  canUse,
  admin,
  onToggle,
  onSetUp,
  children,
}: {
  photo: Photo;
  daylight: boolean;
  dim: boolean;
  garland: boolean;
  onEnter?: () => void;
  fixtures: SceneFixture[];
  canUse: (device: Entity) => boolean;
  admin: boolean;
  onToggle: (device: Entity) => void;
  onSetUp: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      <img
        src={sceneImage(photo, daylight)}
        alt={photo.name}
        className={dim ? 'garage-dim' : ''}
      />
      {onEnter && (
        <button
          className="house-hit"
          aria-label="Open floor plans"
          onClick={onEnter}
        />
      )}
      {garland && (
        <svg
          aria-hidden="true"
          className="smart-garland"
          viewBox="0 0 700 394"
          preserveAspectRatio="none"
        >
          {(photo.christmasPaths?.length
            ? photo.christmasPaths
            : ['M8 12 Q92 58 178 12 Q263 58 350 12 Q436 58 522 12 Q607 58 692 12']
          ).map((path, i) => (
            <path d={path} key={i} />
          ))}
        </svg>
      )}
      {children}
      {fixtures.map((f) => (
        <div key={f.name}>
          {isOn(f.entity) && <img className="smart-effect" src={f.overlay} alt="" />}
          {f.appliance && !f.entity ? (
            <div
              className="smart-pin appliance-pin"
              style={{ left: f.x + '%', top: withinView(f.y) }}
            >
              {f.name} · {f.appliance.value}
            </div>
          ) : (
            <button
              className="smart-pin"
              aria-pressed={isOn(f.entity)}
              style={{ left: f.x + '%', top: withinView(f.y) }}
              disabled={f.entity ? !canUse(f.entity) : !admin}
              onClick={() => (f.entity ? onToggle(f.entity) : onSetUp())}
            >
              {f.name}
              {f.appliance && f.entity?.id.startsWith('light.') ? ' light' : ''} ·{' '}
              {f.entity ? f.entity.state : 'Set up'}
            </button>
          )}
        </div>
      ))}
    </>
  );
}
