import type { laundryReadings } from './readings';
import type { teslaData } from './tesla';
import type { Entity, View } from './model';

export function TeslaCharger({ tesla }: { tesla: ReturnType<typeof teslaData> }) {
  return (
    <section className="smart-charger" aria-label="Tesla Wall Connector" aria-live="polite">
      <strong>Tesla Wall Connector</strong>
      <div data-charging={tesla.charging}>{tesla.label}</div>
      <small>{tesla.status}</small>
      <dl>
        <div>
          <dt>Session energy</dt>
          <dd>{tesla.session}</dd>
        </div>
        <div>
          <dt>Lifetime energy</dt>
          <dd>{tesla.lifetime}</dd>
        </div>
      </dl>
    </section>
  );
}

export function ApplianceStatus({ item }: { item: ReturnType<typeof laundryReadings>[number] }) {
  return (
    <div className="appliance-status">
      <svg
        width="26"
        height="30"
        viewBox="0 0 24 28"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        aria-hidden="true"
      >
        <rect x="2" y="1" width="20" height="26" rx="3" />
        <path d="M2 7h20M5 4h4m7 0h1m1 0h1" />
        <circle cx="12" cy="16.5" r="6.5" />
        <path
          d={item.kind === 'washer' ? 'M6 17q3-3 6 0t6 0' : 'M10 20c3-3-3-4 0-7m4 7c3-3-3-4 0-7'}
        />
      </svg>
      <div>
        <strong>{item.name}</strong>
        <small>
          {item.value}
          {item.details && ' · ' + item.details}
        </small>
      </div>
    </div>
  );
}

const DEVICE_ICONS: Record<string, string> = {
  light: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4',
  fan: 'M12 10C4-1 19 0 14 10M14 12c12-7 9 8 0 2M12 14C18 26 3 23 10 14M10 12C-2 18 1 3 10 10M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
  switch: 'M12 2v9M6 5a9 9 0 1 0 12 0',
};

export function DeviceSwitch({ device, label, title, note, on, busy, disabled, onToggle }: {
  device: Entity;
  label?: string;
  title: string;
  note: string;
  on: boolean;
  busy: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      role="switch"
      title={title}
      aria-label={label}
      aria-checked={on}
      aria-busy={busy}
      disabled={disabled}
      onClick={onToggle}
    >
      <span className="smart-icon">
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path
            d={DEVICE_ICONS[device.id.split('.')[0]] ?? DEVICE_ICONS.switch}
          />
        </svg>
      </span>
      <span>
        <span className="device-title">{label}</span>
        <small>{note}</small>
      </span>
      <i />
    </button>
  );
}

/** Names a floor and opens it alone. In the top view it sits just outside the plan. */
export function FloorCaption({ view, flat, place, stageHeight, open }: {
  view: View;
  flat: boolean;
  place: { top: number; width: number };
  stageHeight: number;
  open: () => void;
}) {
  const planHeight = (place.width * view.bounds[3]) / view.bounds[2];
  const style =
    view.level === 0
      ? { top: Math.max(4, place.top - 31) }
      : { bottom: Math.max(4, stageHeight - place.top - planHeight - 31) };
  return (
    <button
      className={'floor-caption zoom-' + view.level}
      data-flat={flat}
      style={flat ? style : undefined}
      onClick={open}
    >
      {view.level === 0 ? 'First floor' : 'Second floor'}
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      >
        <path d="M9 2h5v5M14 2 9 7M7 14H2V9M2 14l5-5" />
      </svg>
    </button>
  );
}
