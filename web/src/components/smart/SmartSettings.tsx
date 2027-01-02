import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { useMediaQuery } from '../../hooks/useIsMobile';
import { askConfirm } from '../../lib/confirm';
import { ChristmasArtwork } from '../christmas/ChristmasArtwork';
import { Dialog } from '../ui/Dialog';
import { DeviceSettings, type ListedDevice } from './DeviceSettings';
import { laundryRoom, matchArea, roomInventory, validProfile, type Area, type Settings } from './model';
import { temperatureSensors } from './readings';
import { CarSettings, ChristmasLightSettings, RoomSettings } from './RoomSettings';
import { isTelemetry } from './tesla';
import { useBindings } from './useBindings';

const modes = [
  ['control', 'Look and switch', 'Anyone at a wall screen can switch lights and devices, except those for admins only.'],
  ['view', 'Only look', 'A wall screen shows the house, and switches nothing.'],
  ['admin', 'Nothing', 'The house does not open on a wall screen.'],
] as const;

/** Rooms on one side, and what belongs to the chosen one on the other. A phone shows one at a time. */
export function SmartSettings({ initialRoom, initialPanel, placeOnFloor, settings, areas, close, reload }: {
  initialRoom?: string;
  initialPanel?: 'christmas' | 'hidden';
  placeOnFloor?: () => void;
  settings: Settings;
  areas: Area[];
  close: () => void;
  reload: () => Promise<void>;
}) {
  const { bindings, update, save, status, saving } = useBindings(settings.bindings, reload);
  const wide = useMediaQuery('(min-width: 48rem)');
  const [mode, setMode] = useState(settings.mode);
  const [query, setQuery] = useState('');
  const profile = settings.profile;
  const names = profile?.rooms ?? areas.filter((a) => a.id).map((a) => a.name);
  const [chosen, setChosen] = useState<string | undefined>(
    initialPanel ? '#' + initialPanel : initialRoom ? initialRoom : undefined,
  );
  const mapped = roomInventory(names, areas, bindings);
  const temperatures = temperatureSensors(areas);
  const sourceRooms = new Map(areas.map((a) => [a.id, names.filter((name) => matchArea(name, areas, bindings)?.id === a.id)]));
  const all: ListedDevice[] = areas.flatMap((area) => area.entities.filter((d) => !isTelemetry(d)).map((d) => ({
    d,
    area,
    room: bindings['room:' + d.id] || laundryRoom(names, area, d) || sourceRooms.get(area.id)?.[0],
    hidden: bindings['hide:' + d.id] === '1',
  })));
  const hidden = all.filter((item) => item.hidden).length;
  const loose = all.filter((item) => !item.room && !item.hidden);
  const extras: [string, string, string?][] = [
    ...(loose.length ? [['#loose', 'Without a room', String(loose.length)] as [string, string, string]] : []),
    ...(hidden || initialPanel === 'hidden' ? [['#hidden', 'Hidden', String(hidden)] as [string, string, string]] : []),
    ['#screens', 'Wall screens'],
    ...(profile ? [['#christmas', 'Christmas'] as [string, string]] : []),
    ...(names.some((n) => n.toLowerCase() === 'garage') ? [['#car', 'Tesla'] as [string, string]] : []),
    ['#setup', 'Connection and plan'],
  ];
  const words = query.trim().toLowerCase();
  const found = words
    ? all.filter(({ d, area, room }) => [d.name, d.id.replaceAll('_', ' '), d.id, d.kind, area.name, room, bindings['label:' + d.id], bindings['admin:' + d.id] && 'admins only'].join(' ').toLowerCase().includes(words))
    : [];
  // A wide screen always has one open. Its first room may come later, with the devices.
  const view = chosen ?? (wide ? (names.length && settings.connected ? names[0] : '#setup') : undefined);
  const room = names.includes(view ?? '') ? view! : undefined;
  const title = room ?? extras.find(([id]) => id === view)?.[1] ?? (view === '#hidden' ? 'Hidden' : 'Without a room');
  const pane = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { pane.current?.scrollTo(0, 0); }, [view, words]);

  const open = (id: string) => { setChosen(id); setQuery(''); };
  const list = (devices: ListedDevice[], empty: string, showRoom = true) => (
    <DeviceSettings devices={devices} names={names} bindings={bindings} sourceRooms={sourceRooms} update={update} showRoom={showRoom} empty={empty} />
  );
  const choice = (id: string, label: string, note?: string) => (
    <button key={id} aria-current={!words && view === id ? 'true' : undefined} onClick={() => open(id)}>
      <span>{label}</span>{note && <small>{note}</small>}
    </button>
  );

  return (
    <Dialog title="House settings" onClose={close} size="wide" className="smart-dialog">
      <div className="house-settings">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Find a device" placeholder="Find a device" />
        <div className="house-columns">
          {(wide || (!view && !words)) && (
            <nav aria-label="House settings">
              {names.length > 0 && <h3>Rooms</h3>}
              {names.map((name) => choice(name, name, String(all.filter((item) => item.room === name && !item.hidden).length || '')))}
              <h3>The house</h3>
              {extras.map(([id, label, note]) => choice(id, label, note))}
            </nav>
          )}
          {(wide || view || words) && (
            <div className="house-pane" ref={pane} role="region" aria-label={words ? 'Found devices' : title}>
              {words ? list(found, 'No device has that name.') : (
                <>
                  <header>
                    {!wide && <button onClick={() => setChosen(undefined)}>‹ Rooms</button>}
                    <h3>{title}</h3>
                  </header>
                  {room && (
                    <>
                      {list(all.filter((item) => item.room === room), 'Nothing in this room yet. Find a device above and choose this room for it.', false)}
                      <RoomSettings key={room} name={room} photo={profile?.photos.find((p) => p.room === names.indexOf(room))} mapped={mapped[names.indexOf(room)]} areas={areas} bindings={bindings} temperatures={temperatures} update={update} hasPlan={!!profile} />
                    </>
                  )}
                  {view === '#loose' && <><p>Press a name to choose its room, or switch off what you do not need.</p>{list(loose, 'Every device has a room.')}</>}
                  {view === '#hidden' && list(all.filter((item) => item.hidden), 'Nothing is hidden.')}
                  {view === '#screens' && (
                    <fieldset>
                      <legend>What can people do with the house on a wall screen? Admins can always do everything.</legend>
                      {modes.map(([value, label, text]) => (
                        <label className="house-row" key={value}>
                          <span>{label}<small>{text}</small></span>
                          <input type="radio" name="access" checked={mode === value} onChange={() => {
                            const before = mode;
                            setMode(value);
                            void save(() => api.put('/api/smart/access', { mode: value }), 'Saved', () => setMode(before));
                          }} />
                        </label>
                      ))}
                    </fieldset>
                  )}
                  {view === '#christmas' && profile && (
                    <>
                      <ChristmasLightSettings profile={profile} names={names} mapped={mapped} areas={areas} bindings={bindings} update={update} />
                      <ChristmasArtwork disabled={saving} />
                    </>
                  )}
                  {view === '#car' && <CarSettings areas={areas} bindings={bindings} update={update} />}
                  {view === '#setup' && (
                    <>
                      <div className="house-row">
                        <span>Home Assistant <small>{settings.connected ? 'Connected' : 'Not connected yet'}</small></span>
                        <Link to="/integrations/home-assistant">{settings.connected ? 'Change' : 'Connect'}</Link>
                      </div>
                      {placeOnFloor && (
                        <div className="house-row">
                          <span>Icons on the floor plan <small>Tap a spot to add one.</small></span>
                          <button disabled={saving} onClick={placeOnFloor}>Place icons</button>
                        </div>
                      )}
                      <div className="house-row">
                        <span>Floor plan and photos <small>{profile ? `${profile.rooms.length} rooms. A new file keeps your device settings.` : 'Choose a Smart home JSON file.'}</small></span>
                        <label className="house-file">
                          {profile ? 'Replace' : 'Choose file'}
                          <input disabled={saving} type="file" aria-label="Import private floor plan" accept=".json" onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file || (profile && !(await askConfirm('Replace the floor plan?', 'Replace', { message: 'The plan and room photos you have now are deleted. Your device settings stay.' })))) return;
                            void save(async () => {
                              if (file.size > 10 * 1024 * 1024) throw new Error('Choose a plan under 10 MB.');
                              const parsed = await file.text().then(JSON.parse).catch(() => null);
                              if (!parsed || !validProfile(parsed)) throw new Error('This is not a Smart home file.');
                              await api.put('/api/smart/profile', parsed);
                            }, 'Floor plan saved');
                          }} />
                        </label>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        <p role="status" data-failed={status.failed}>{saving ? 'Saving…' : status.text || 'Changes save by themselves.'}</p>
      </div>
    </Dialog>
  );
}
