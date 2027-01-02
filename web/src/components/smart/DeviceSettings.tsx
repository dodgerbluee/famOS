import { useState } from 'react';
import { Choose } from './Choose';
import { laundryRoom, type Area, type Settings } from './model';
import type { Update } from './useBindings';

export interface ListedDevice {
  d: Area['entities'][number];
  area: Area;
  room?: string;
  hidden: boolean;
}

const groups: [string, RegExp][] = [
  ['Lights and switches', /^(light|switch|fan)\./],
  ['Cameras', /^camera\./],
  ['Other', /^(?!(binary_)?sensor\.)/],
  ['Sensors', /^/],
];

/** Each device on one row, with a switch for whether it shows. Its name opens the rest. */
export function DeviceSettings({ devices, names, bindings, sourceRooms, update, showRoom, empty }: {
  devices: ListedDevice[];
  names: string[];
  bindings: Settings['bindings'];
  sourceRooms: Map<string, string[]>;
  update: Update;
  /** The list is from the whole house, so say where each device is. */
  showRoom?: boolean;
  empty: string;
}) {
  const [expanded, setExpanded] = useState('');
  const kind = (id: string) => groups.find(([, test]) => test.test(id))![0];
  if (!devices.length) return <p>{empty}</p>;
  const shown = groups.map(([title]) => ({ title, group: devices.filter(({ d }) => kind(d.id) === title) })).filter(({ group }) => group.length);
  return shown.map(({ title, group }, place) => (
      <section key={title}>
        <h4>{title}{place === 0 && <span aria-hidden="true">Show</span>}</h4>
        {group.map(({ d, area, room, hidden }) => {
          const label = bindings['label:' + d.id] || d.name;
          const admin = bindings['admin:' + d.id] === '1';
          const open = expanded === d.id;
          const details = [
            showRoom && (room || 'No room'),
            /sensor\./.test(d.id) && d.state + (d.unit && ' ' + d.unit),
            admin && 'Admins only',
          ].filter(Boolean).join(' · ');
          return (
            <div key={d.id} className="house-device" data-hidden={hidden}>
              <div className="house-row">
                <button className="house-name" aria-expanded={open} onClick={() => setExpanded(open ? '' : d.id)}>
                  <svg aria-hidden="true" viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m7.5 5 5 5-5 5" /></svg>
                  <span><strong>{label}</strong>{details && <small>{details}</small>}</span>
                </button>
                <label className="house-switch">
                  <span className="sr-only">Show {label}</span>
                  <input type="checkbox" role="switch" className="hz-switch" checked={!hidden} onChange={(e) => update({ ['hide:' + d.id]: e.target.checked ? undefined : '1' })} />
                </label>
              </div>
              {open && (
                <div className="house-more">
                  <label className="house-row">
                    <span>Name</span>
                    <NameField key={label} value={bindings['label:' + d.id] ?? ''} original={d.name} save={(name) => update({ ['label:' + d.id]: name || undefined })} />
                  </label>
                  <div className="house-row">
                    <span>Room</span>
                    <Choose
                      title={'Room of ' + label}
                      value={bindings['room:' + d.id] ?? ''}
                      choices={[
                        { value: '', label: 'Automatic · ' + (laundryRoom(names, area, d) || sourceRooms.get(area.id)?.join(', ') || 'No room') },
                        ...names.map((name) => ({ value: name, label: name })),
                      ]}
                      onChange={(v) => update({ ['room:' + d.id]: v || undefined })}
                    />
                  </div>
                  {!/^(binary_)?sensor\./.test(d.id) && (
                    <label className="house-row">
                      <span>{d.id.startsWith('camera.') ? 'Only admins can watch it' : 'Only admins can switch it'}</span>
                      <input type="checkbox" role="switch" className="hz-switch" checked={admin} onChange={() => update({ ['admin:' + d.id]: admin ? undefined : '1' })} />
                    </label>
                  )}
                  <small>In Home Assistant: {d.id}{area.name && ', ' + area.name}</small>
                </div>
              )}
            </div>
          );
        })}
      </section>
  ));
}

/** Saves on Enter and when the field is left. Escape puts the name back. */
function NameField({ value, original, save }: { value: string; original: string; save: (name: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <input
      value={text}
      placeholder={original}
      maxLength={200}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => { if (text.trim() !== value) save(text.trim()); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key !== 'Escape' || text === value) return;
        e.preventDefault();
        e.stopPropagation();
        setText(value);
      }}
    />
  );
}
