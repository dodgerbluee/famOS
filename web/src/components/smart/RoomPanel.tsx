import type { ReactNode } from 'react';
import { canControl, isOn, type Entity, type Settings } from './model';
import type { laundryReadings } from './readings';
import { ApplianceStatus, DeviceSwitch } from './SmartParts';

interface ChristmasSwitch {
  title: string;
  note: string;
  on: boolean;
  disabled: boolean;
  onToggle: () => void;
}

/** Everything in one room: its readings, its devices and the way to its photo. */
export function RoomPanel({
  open,
  onClose,
  place,
  room,
  roomName,
  names,
  hasArea,
  climate,
  climateSource,
  outsideRooms,
  photo,
  devices,
  titles,
  laundry,
  hiddenCount,
  christmas,
  charger,
  shownElsewhere,
  hasOtherControls,
  admin,
  settings,
  pending,
  toggle,
  onPickRoom,
  onSelect,
  onOpenPhoto,
  onManageHidden,
  onSetUp,
}: {
  open: boolean;
  onClose: () => void;
  place: string;
  room: number;
  roomName: string;
  names: string[];
  hasArea: boolean;
  climate: string;
  climateSource?: string;
  outsideRooms: { id: number }[];
  photo?: string;
  devices: Entity[];
  titles: Map<string, string>;
  laundry: ReturnType<typeof laundryReadings>;
  hiddenCount: number;
  christmas?: ChristmasSwitch;
  charger?: ReactNode;
  /** The device behind the Christmas lights, which have a switch of their own. */
  shownElsewhere?: string;
  hasOtherControls: boolean;
  admin: boolean;
  settings: Settings;
  pending: Record<string, unknown>;
  toggle: (devices: Entity[], on: boolean) => Promise<void>;
  onPickRoom: () => void;
  onSelect: (room: number) => void;
  onOpenPhoto: () => void;
  onManageHidden: () => void;
  onSetUp: () => void;
}) {
  const readOnly = !admin && settings.mode === 'view';
  const active = devices.filter(
    (d) => isOn(d) && canControl(d, admin, settings) && !Object.hasOwn(pending, d.id),
  );
  return (
    <aside data-open={open}>
      <div className="smart-room-head">
        <button
          className="smart-close"
          aria-label="Close device panel"
          onClick={onClose}
        >
          ×
        </button>
        <div className="smart-kicker">{place}</div>
        <button
          className="room-heading"
          onClick={onPickRoom}
          aria-label={'Choose room, ' + roomName}
          aria-haspopup="dialog"
        >
          {roomName}
          <svg
            width="20"
            height="20"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M4 5h16M4 12h16M4 19h16" />
          </svg>
        </button>
        <small>
          {devices.length
            ? devices.filter(isOn).length + ' of ' + devices.length + ' devices on'
            : laundry.length
              ? 'Cycle status'
              : hasArea
                ? 'No visible controls'
                : 'No linked area'}
          {readOnly && ' · View only'}
        </small>
        {climate && (
          <div className="room-climate" title={climateSource}>
            {climate}
          </div>
        )}
        {outsideRooms.length > 0 && (
          <div className="outside-rooms" role="group" aria-label="Exterior rooms">
            {outsideRooms.map((p) => (
              <button key={p.id} aria-pressed={p.id === room} onClick={() => onSelect(p.id)}>
                {names[p.id]}
              </button>
            ))}
          </div>
        )}
        {photo && (
          <button className="room-view-link" onClick={onOpenPhoto}>
            <img alt="" src={photo} />
            View room<span aria-hidden="true">↗</span>
          </button>
        )}
      </div>
      <div className="smart-devices">
        {laundry.map((item) => <ApplianceStatus key={item.kind} item={item} />)}
        {christmas && (
          <button
            role="switch"
            aria-label={christmas.title}
            aria-checked={christmas.on}
            disabled={christmas.disabled}
            onClick={christmas.onToggle}
          >
            <span className="smart-icon">
              <svg
                width="23"
                height="23"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                viewBox="0 0 24 24"
              >
                <path d="M12 2 5 11h3l-5 8h18l-5-8h3ZM12 19v4" />
              </svg>
            </span>
            <span>
              {christmas.title}
              <small>{christmas.note}</small>
            </span>
            <i />
          </button>
        )}
        {charger}
        {hiddenCount > 0 && (
          <button
            className="hidden-devices"
            onClick={onManageHidden}
          >
            Manage {hiddenCount} hidden {hiddenCount === 1 ? 'device' : 'devices'}
          </button>
        )}
        {!devices.length &&
          !hiddenCount &&
          !laundry.length &&
          !hasOtherControls && (
            <div className="smart-empty">
              <p>{hasArea ? 'No visible devices' : 'No linked area'}</p>
              {admin && <button onClick={onSetUp}>Assign devices</button>}
            </div>
          )}
        {devices
          .filter((d) => d.id !== shownElsewhere)
          .map((d) => {
            const locked = !admin && settings.bindings['admin:' + d.id] === '1';
            return (
              <DeviceSwitch
                key={d.id}
                device={d}
                label={titles.get(d.id)}
                title={settings.bindings['label:' + d.id] || d.name}
                note={locked ? 'Admins only' : d.state}
                on={isOn(d)}
                busy={Object.hasOwn(pending, d.id)}
                disabled={!canControl(d, admin, settings) || Object.hasOwn(pending, d.id)}
                onToggle={() => void toggle([d], !isOn(d))}
              />
            );
          })}
      </div>
      {!readOnly && !!devices.length && (
        <button
          className="room-off"
          disabled={!active.length}
          onClick={() => void toggle(active, false)}
        >
          Turn room off
        </button>
      )}
    </aside>
  );
}
