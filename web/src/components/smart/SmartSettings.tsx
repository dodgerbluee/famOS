import { reading, roomTemperature, temperatureSensors } from './readings';
import { christmasEnabled, christmasSource } from './christmas';
import { useState, type FormEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { ChristmasArtwork } from '../christmas/ChristmasArtwork';
import { api } from '../../api/client';
import {
  controls,
  laundryRoom,
  matchArea,
  matchFixture,
  roomInventory,
  validProfile,
  type Area,
  type Settings,
} from './model';

import { isTelemetry, sources, teslaData } from './tesla';

type Choice = { value: string; label: string };
export function Choose({
  title,
  value,
  choices,
  onChange,
}: {
  title: string;
  value: string;
  choices: Choice[];
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const filtered = choices.filter((c) => c.label.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      <button
        className="assign"
        aria-haspopup="dialog"
        aria-label={title}
        onClick={() => {
          setQuery('');
          setOpen(true);
        }}
      >
        <span>{choices.find((c) => c.value === value)?.label ?? 'Missing · reassign'}</span> <span>›</span>
      </button>
      {open && (
        <Dialog title={title} className="smart-picker" onClose={() => setOpen(false)}>
          <input
            aria-label="Search choices"
            type="search"
            placeholder="Search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="room-list">
            {filtered.map((c) => (
              <button
                key={c.value}
                aria-pressed={value === c.value}
                onClick={() => {
                  onChange(c.value);
                  setOpen(false);
                }}
              >
                {c.label}
              </button>
            ))}
          </div>
          {!filtered.length && <p>No matches</p>}
        </Dialog>
      )}
    </>
  );
}

const modes = [
  [
    'control',
    'Kiosks can control',
    'Shared screens can operate visible devices. Mark individual devices as admin only in Devices.',
  ],
  ['view', 'Kiosks can view', 'Show the plan and device states. Only admins can toggle devices.'],
  ['admin', 'Admins only', 'Hide Smart on shared screens and block kiosk access to the dashboard.'],
] as const;
export function SmartSettings({
  initialRoom,
  initialPanel,
  placeOnFloor,
  settings,
  areas,
  close,
  reload,
}: {
  initialRoom?: string;
  initialPanel?: 'christmas' | 'hidden';
  placeOnFloor?: () => void;
  settings: Settings;
  areas: Area[];
  close: () => void;
  reload: () => Promise<void>;
}) {
  const [tab, setTab] = useState(
    initialPanel === 'hidden'
      ? 'Devices'
      : initialPanel === 'christmas' || initialRoom
        ? 'Rooms'
        : settings.connected
          ? 'Devices'
          : 'Connection',
  );
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [bindings, setBindings] = useState(settings.bindings);
  const [mode, setMode] = useState(settings.mode);
  const [url, setUrl] = useState(settings.url);
  const [token, setToken] = useState('');
  const [query, setQuery] = useState(initialRoom ?? '');
  const [filter, setFilter] = useState(initialPanel === 'hidden' ? 'Hidden' : 'All');
  const [expanded, setExpanded] = useState('');
  const profile = settings.profile;
  const names = profile?.rooms ?? areas.filter((a) => a.id).map((a) => a.name);
  const mapped = roomInventory(names, areas, bindings);
  const temperatures = temperatureSensors(areas);
  const changed =
    Object.keys(bindings).length !== Object.keys(settings.bindings).length ||
    Object.entries(bindings).some(([key, value]) => settings.bindings[key] !== value);
  const dirty = changed || settings.mode !== mode;
  const update = (key: string, value?: string) => {
    setBindings((current) => {
      const next = { ...current };
      if (value == null) delete next[key];
      else next[key] = value;
      return next;
    });
    setFeedback('');
  };
  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setFeedback('');
    try {
      await action();
      setToken('');
      await reload();
      setFeedback(success);
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : 'Could not save Smart settings');
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    await run(async () => {
      if (changed) await api.put('/api/smart/bindings', bindings);
      if (settings.mode !== mode) await api.put('/api/smart/access', { mode });
    }, 'Changes saved.');
  }
  function connect(e: FormEvent) {
    e.preventDefault();
    void run(async () => {
      await api.put('/api/smart/connection', { url, token });
      if (url.replace(/\/+$/, '') !== settings.url) setBindings({});
    }, 'Home Assistant connected.');
  }
  const tesla = teslaData(areas, bindings);
  const sourceRooms = new Map(
    areas.map((a) => [a.id, names.filter((name) => matchArea(name, areas, bindings)?.id === a.id)]),
  );
  const all = areas.flatMap((a) =>
    a.entities
      .filter((d) => !isTelemetry(d))
      .map((d) => ({
        d,
        area: a,
        room: bindings['room:' + d.id] || laundryRoom(names, a, d) || sourceRooms.get(a.id)?.[0],
        hidden: bindings['hide:' + d.id] === '1',
      })),
  );
  const devices = all.filter(({ d, area, room, hidden }) => {
    if (
      (filter === 'Hidden' && !hidden) ||
      (filter === 'Temperature' && !temperatures.has(d.id)) ||
      (filter === 'Laundry' &&
        !['washer', 'dryer'].includes(d.kind) &&
        !/\b(washer|dryer)\b/i.test((d.name + ' ' + d.id).replaceAll('_', ' '))) ||
      (filter === 'Unassigned' && room) ||
      (filter === 'Admin only' && !bindings['admin:' + d.id])
    )
      return false;
    return [d.name, d.id, area.name, room, bindings['label:' + d.id]]
      .join(' ')
      .toLowerCase()
      .includes(query.toLowerCase());
  });
  const rooms = names
    .map((name, i) => ({ name, i }))
    .filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()));
  function dismiss() {
    if (!busy && (!dirty || window.confirm('Discard unsaved changes?'))) close();
  }
  return (
    <Dialog title="Smart settings" onClose={dismiss} className="smart-dialog">
      <fieldset disabled={busy} className="smart-form">
        <nav>
          {['Devices', 'Rooms', 'Access', 'Connection'].map((section) => (
            <button
              key={section}
              aria-pressed={tab === section}
              onClick={() => {
                setTab(section);
                setQuery('');
                setFeedback('');
              }}
            >
              {section}
            </button>
          ))}
        </nav>
        {(tab === 'Rooms' || tab === 'Devices') && (
          <div className="smart-search">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search"
              placeholder={tab === 'Devices' ? 'Find a device, entity ID or room' : 'Find a room'}
            />
            {tab === 'Devices' && (
              <div className="smart-filters">
                {['All', 'Temperature', 'Laundry', 'Unassigned', 'Hidden', 'Admin only'].map((f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {f}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="smart-scroll" key={tab}>
          {tab === 'Rooms' && placeOnFloor && (
            <button disabled={dirty} onClick={placeOnFloor}>
              {dirty ? 'Save changes to place floor icons' : 'Place floor icons'}
            </button>
          )}
          {tab === 'Devices' && (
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
          )}
          {tab === 'Rooms' && (
            <>
              {profile && (
                <details className="smart-tesla-settings" open={initialPanel === 'christmas' || undefined}>
                  <summary>Christmas lights</summary>
                  <p>
                    Choose a smart plug, switch or light for the front of the house. Room lights use devices
                    assigned to that room. Visual only changes the picture. Hiding a control leaves the real
                    switch unchanged.
                  </p>
                  <label className="smart-check">
                    <input
                      type="checkbox"
                      checked={christmasEnabled(profile, bindings)}
                      onChange={(e) => update('christmas:enabled', e.target.checked ? '1' : '0')}
                    />{' '}
                    Show Christmas controls
                  </label>
                  {christmasEnabled(profile, bindings) &&
                    [undefined, ...names].map((name) => {
                      const { key, id, options } = christmasSource(name, mapped, names, bindings, areas);
                      const label = name ?? 'Front exterior';
                      if (name === undefined && !profile.photos.some((p) => p.room == null)) return null;
                      if (
                        !label.toLowerCase().includes(query.toLowerCase()) &&
                        !'christmas lights'.includes(query.toLowerCase())
                      )
                        return null;
                      return (
                        <div className="device-config config-row room-config" key={key}>
                          <span>{label}</span>
                          <Choose
                            title={'Christmas lights · ' + label}
                            value={id ?? ''}
                            choices={[
                              { value: '', label: 'Visual only' },
                              { value: 'hidden', label: 'Hide' },
                              ...options.map((d) => ({
                                value: d.id,
                                label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id,
                              })),
                            ]}
                            onChange={(v) => update(key, v || undefined)}
                          />
                        </div>
                      );
                    })}
                </details>
              )}
              {names.some((n) => n.toLowerCase() === 'garage') &&
                'garage tesla wall connector vehicle location energy'.includes(query.toLowerCase()) && (
                  <details className="smart-tesla-settings">
                    <summary>Garage · Tesla Wall Connector &amp; location</summary>
                    <p>
                      The floor plan shows the car only when its location reports Home. Choose a source if
                      automatic matching is ambiguous.
                    </p>
                    {(Object.keys(sources) as (keyof typeof sources)[]).map((k) => {
                      const key = 'tesla:' + k;
                      return (
                        <div key={k} className="device-config config-row room-config">
                          <strong>{sources[k]}</strong>
                          <Choose
                            title={'Select ' + sources[k]}
                            value={bindings[key] ?? ''}
                            choices={[
                              { value: '', label: 'Auto · ' + (tesla.match(k)?.name ?? 'No unique match') },
                              { value: 'disabled', label: 'Off' },
                              ...tesla.options[k].map((e) => ({ value: e.id, label: e.name + ' · ' + e.id })),
                            ]}
                            onChange={(v) => update(key, v || undefined)}
                          />
                        </div>
                      );
                    })}
                  </details>
                )}

              <div className="smart-caption">
                <span>Floor plan</span>
                <span>Home Assistant area</span>
              </div>
              {!profile && <p>Smart uses Home Assistant areas until you import a floor plan.</p>}
              {rooms.map(({ name, i }) => {
                const area = matchArea(name, areas, bindings);
                const photo = profile?.photos.find((p) => p.room === i);
                const key = 'area:' + name;
                const sensorKey = 'temperature:' + name;
                const auto = roomTemperature(name, mapped[i], temperatures, {});
                const currentSensor = roomTemperature(name, mapped[i], temperatures, bindings);
                return (
                  <div className="device-config" key={name}>
                    {profile ? (
                      <div className="config-row room-config">
                        <div>
                          <strong>{name}</strong>
                          <small>
                            {controls(mapped[i]).length} controls · {area ? 'Linked' : 'No area'}
                          </small>
                        </div>
                        <Choose
                          title={'Link ' + name}
                          value={bindings[key] ?? '__auto'}
                          onChange={(v) => update(key, v === '__auto' ? undefined : v)}
                          choices={[
                            {
                              value: '__auto',
                              label: 'Auto · ' + (matchArea(name, areas, {})?.name ?? 'No match'),
                            },
                            { value: '', label: 'Unassigned' },
                            ...areas.filter((a) => a.id).map((a) => ({ value: a.id, label: a.name })),
                          ]}
                        />
                      </div>
                    ) : (
                      <strong>{name}</strong>
                    )}
                    <div className="config-row room-config smart-extra">
                      <span>
                        Temperature{' '}
                        <small>{reading(currentSensor) ?? (currentSensor ? 'Unavailable' : '')}</small>
                      </span>
                      <Choose
                        title={'Temperature · ' + name}
                        value={bindings[sensorKey] ?? ''}
                        choices={[
                          { value: '', label: 'Auto · ' + (auto?.name ?? 'No unique sensor') },
                          { value: 'off', label: 'Hide temperature' },
                          ...[...temperatures.values()].map((d) => ({
                            value: d.id,
                            label: [
                              bindings['hide:' + d.id] === '1' ? 'Show & use' : '',
                              bindings['label:' + d.id] || d.name,
                              reading(d),
                              d.id,
                            ]
                              .filter(Boolean)
                              .join(' · '),
                          })),
                        ]}
                        onChange={(v) => {
                          update(sensorKey, v || undefined);
                          if (temperatures.has(v)) update('hide:' + v, undefined);
                        }}
                      />
                    </div>
                    {photo?.devices?.map((f) => {
                      const k = name + '/' + f.name;
                      return (
                        <div className="config-row room-config smart-extra" key={k}>
                          <span>{f.name}</span>
                          <Choose
                            title={'Link ' + f.name}
                            value={bindings[k] ?? '__auto'}
                            onChange={(v) => update(k, v === '__auto' ? undefined : v)}
                            choices={[
                              {
                                value: '__auto',
                                label: 'Auto · ' + (matchFixture(f, name, mapped[i], {})?.name ?? 'No match'),
                              },
                              { value: '', label: 'Hide marker' },
                              ...controls(mapped[i]).map((d) => ({
                                value: d.id,
                                label: (bindings['label:' + d.id] || d.name) + ' · ' + d.id,
                              })),
                            ]}
                          />
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </>
          )}
          {tab === 'Access' && (
            <>
              <h3>Shared screens</h3>
              <p>Admins always have full control. Parents and kids do not have access to Smart.</p>
              {modes.map(([value, title, desc]) => (
                <label className="smart-mode" key={value}>
                  <input
                    type="radio"
                    name="access"
                    checked={mode === value}
                    onChange={() => {
                      setMode(value);
                      setFeedback('');
                    }}
                  />
                  <span>
                    <strong>{title}</strong>
                    <small>{desc}</small>
                  </span>
                </label>
              ))}
            </>
          )}
          {tab === 'Connection' && (
            <>
              <h3>Home Assistant</h3>
              <p>
                Use the address reachable from the famOS server and a long-lived access token from your Home
                Assistant profile.
              </p>
              <form onSubmit={connect}>
                <label>
                  Server URL
                  <input
                    type="url"
                    required
                    placeholder="https://home.example.org"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                  />
                </label>
                <label>
                  Access token
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={settings.connected ? 'Connected · enter a new token to replace' : ''}
                    required
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                  />
                </label>
                <button disabled={dirty} type="submit">
                  Test and connect
                </button>
                {settings.connected && (
                  <button
                    disabled={dirty}
                    type="button"
                    onClick={() => {
                      if (window.confirm('Disconnect and remove device mappings?'))
                        void run(async () => {
                          await api.delete('/api/smart/connection');
                          setUrl('');
                          setBindings({});
                        }, 'Disconnected.');
                    }}
                  >
                    Disconnect
                  </button>
                )}
              </form>
              <ChristmasArtwork disabled={dirty} />
              <h3>Private floor plan</h3>
              <p>
                {profile
                  ? profile.rooms.length + ' rooms · Replacing the plan keeps your device settings.'
                  : 'Choose a Smart home JSON file to add floor views and room photos.'}
              </p>
              <input
                disabled={dirty}
                type="file"
                aria-label="Import private floor plan"
                accept=".json"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file || (profile && !window.confirm('Replace this floor plan?'))) return;
                  void run(async () => {
                    if (file.size > 10 * 1024 * 1024) throw new Error('Choose a plan under 10 MB.');
                    const parsed = JSON.parse(await file.text());
                    if (!validProfile(parsed)) throw new Error('Invalid Smart home file.');
                    await api.put('/api/smart/profile', parsed);
                  }, 'Floor plan saved.');
                }}
              />
            </>
          )}
        </div>
        <footer>
          <span role="status">
            {busy
              ? 'Saving…'
              : feedback ||
                (dirty
                  ? 'Unsaved changes'
                  : tab === 'Devices'
                    ? 'Select a device name to edit its label and access.'
                    : '')}
          </span>
          <button disabled={!dirty} onClick={save}>
            Save changes
          </button>
        </footer>
      </fieldset>
    </Dialog>
  );
}
