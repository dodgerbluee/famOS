import { useState } from 'react';
import { Choose } from './Choose';
import { laundryRoom, type Area, type Settings } from './model';
import type { temperatureSensors } from './readings';

export interface ListedDevice {
  d: Area['entities'][number];
  area: Area;
  room?: string;
  hidden: boolean;
}

/** Every device: its name, its room, and who may see or switch it. */
export function DeviceSettings({ devices, all, names, bindings, temperatures, sourceRooms, update }: {
  /** What the search and the filter leave. */
  devices: ListedDevice[];
  all: ListedDevice[];
  names: string[];
  bindings: Settings['bindings'];
  temperatures: ReturnType<typeof temperatureSensors>;
  sourceRooms: Map<string, string[]>;
  update: (key: string, value?: string) => void;
}) {
  const [expanded, setExpanded] = useState('');
  return (
    <>
      <div className="smart-caption">
        <span>{devices.length} devices & sensors</span>
        <span>{all.filter((d) => d.hidden).length} hidden</span>
      </div>
      {devices.map(({ d, area, room, hidden }) => {
        const label = bindings['label:' + d.id] || d.name;
        const admin = bindings['admin:' + d.id] === '1';
        return (
          <div key={d.id} className="device-config" data-hidden={hidden}>
            <div className="config-row">
              <button
                className="entity-title"
                aria-expanded={expanded === d.id}
                onClick={() => setExpanded(expanded === d.id ? '' : d.id)}
              >
                <strong>
                  {label} {admin ? ' · Admin' : ''}
                </strong>
                <small>{d.id}</small>
                {(temperatures.has(d.id) || ['washer', 'dryer'].includes(d.kind)) && (
                  <small>
                    {d.state}
                    {d.unit}
                  </small>
                )}
              </button>
              <Choose
                title={'Assign ' + label}
                value={bindings['room:' + d.id] ?? ''}
                choices={[
                  {
                    value: '',
                    label:
                      'Auto · ' +
                      (laundryRoom(names, area, d) ||
                        sourceRooms.get(area.id)?.join(', ') ||
                        'Unassigned'),
                  },
                  ...names.map((name) => ({ value: name, label: name })),
                ]}
                onChange={(v) => update('room:' + d.id, v || undefined)}
              />
              <button
                className="visibility"
                aria-label={(hidden ? 'Show ' : 'Hide ') + label}
                aria-pressed={hidden}
                onClick={() => update('hide:' + d.id, hidden ? undefined : '1')}
              >
                {hidden ? 'Show' : 'Hide'}
              </button>
            </div>
            {expanded === d.id && (
              <div className="smart-extra">
                <label>
                  Display name
                  <input
                    value={bindings['label:' + d.id] ?? ''}
                    placeholder={d.name}
                    onChange={(e) => update('label:' + d.id, e.target.value || undefined)}
                  />
                </label>
                <small>
                  Home Assistant · {area.name} → {room || 'Unassigned'}
                </small>
                {!/^(binary_)?sensor\./.test(d.id) && (
                  <label className="smart-check">
                    <input
                      type="checkbox"
                      checked={admin}
                      onChange={() => update('admin:' + d.id, admin ? undefined : '1')}
                    />
                    {d.id.startsWith('camera.') ? 'Only admins can view' : 'Only admins can toggle'}
                  </label>
                )}
              </div>
            )}
          </div>
        );
      })}
      {!devices.length && (
        <p>
          {all.length
            ? 'No matching devices.'
            : 'No devices yet. Check the Home Assistant connection.'}
        </p>
      )}
    </>
  );
}
