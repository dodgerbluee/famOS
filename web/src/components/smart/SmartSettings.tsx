import { askConfirm, askDiscard } from '../../lib/confirm';
import { useUnsavedForm } from '../../lib/unsaved';
import { temperatureSensors } from './readings';
import { DeviceSettings } from './DeviceSettings';
import { RoomSettings } from './RoomSettings';
import { useState, type FormEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { ChristmasArtwork } from '../christmas/ChristmasArtwork';
import { api } from '../../api/client';
import {
  laundryRoom,
  matchArea,
  roomInventory,
  validProfile,
  type Area,
  type Settings,
} from './model';

import { isTelemetry } from './tesla';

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
  const profile = settings.profile;
  const names = profile?.rooms ?? areas.filter((a) => a.id).map((a) => a.name);
  const mapped = roomInventory(names, areas, bindings);
  const temperatures = temperatureSensors(areas);
  const changed =
    Object.keys(bindings).length !== Object.keys(settings.bindings).length ||
    Object.entries(bindings).some(([key, value]) => settings.bindings[key] !== value);
  const dirty = changed || settings.mode !== mode;
  const unsaved = dirty || Boolean(token) || url !== settings.url;
  useUnsavedForm(unsaved);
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
  async function dismiss() {
    if (!busy && (!unsaved || (await askDiscard()))) close();
  }
  return (
    <Dialog title="Smart settings" onClose={dismiss} size="wide" busy={busy} className="smart-dialog">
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
            <DeviceSettings
              devices={devices}
              all={all}
              names={names}
              bindings={bindings}
              temperatures={temperatures}
              sourceRooms={sourceRooms}
              update={update}
            />
          )}
          {tab === 'Rooms' && (
            <RoomSettings
              profile={profile}
              showChristmas={initialPanel === 'christmas'}
              names={names}
              mapped={mapped}
              areas={areas}
              bindings={bindings}
              temperatures={temperatures}
              query={query}
              update={update}
            />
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
                Use the address reachable from the Horizon server and a long-lived access token from your Home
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
                    placeholder={settings.connected ? 'Saved. Enter a new one to replace it.' : ''}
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
                    onClick={async () => {
                      if (await askConfirm('Disconnect Home Assistant?', 'Disconnect', { message: 'Its address and token, and the rooms and names you gave to devices, are deleted. Nothing changes in Home Assistant.' }))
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
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file || (profile && !(await askConfirm('Replace the floor plan?', 'Replace', { message: 'The plan and room photos you have now are deleted. Your device settings stay.' })))) return;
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
