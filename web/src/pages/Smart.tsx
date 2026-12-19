import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client';
import { Floor } from '../components/smart/Floor';
import { SmartSettings } from '../components/smart/SmartSettings';
import {
  controls,
  matchArea,
  matchFixture,
  validProfile,
  type Area,
  type Entity,
  type Settings,
} from '../components/smart/model';
import './Smart.css';

const isOn = (d?: Entity) => d?.state === 'on';
const controllable = (d?: Entity) => !!d && ['on', 'off'].includes(d.state);

export default function Smart() {
  const [settings, setSettings] = useState<Settings>();
  const [areas, setAreas] = useState<Area[]>([]);
  const [error, setError] = useState('');
  const [commandError, setCommandError] = useState('');
  const [editing, setEditing] = useState(false);
  const [level, setLevel] = useState(0);
  const [room, setRoom] = useState(0);
  const [flat, setFlat] = useState(false);
  const [detail, setDetail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [labels, setLabels] = useState(true);
  const [portrait, setPortrait] = useState(window.innerWidth < 640);
  const sequence = useRef(0);
  const settingsRequest = useRef(0);
  const [stageHeight, setStageHeight] = useState(0);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setStageHeight(entry.contentRect.height));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const result = await api.get<Area[]>('/api/smart/areas');
      if (id === sequence.current) {
        setAreas(result);
        setError('');
      }
    } catch (e) {
      if (id === sequence.current) setError((e as Error).message);
    }
  }, []);
  const load = useCallback(async () => {
    const id = ++settingsRequest.current;
    const next = await api.get<Settings>('/api/smart/settings');
    if (id !== settingsRequest.current) return;
    ++sequence.current;
    if (next.profile && !validProfile(next.profile)) next.profile = null;
    setSettings(next);
    setAreas([]);
    setError('');
    setCommandError('');
    setRoom(0);
    setLevel(0);
    setDetail(false);
    if (next.url) await refresh();
  }, [refresh]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load().catch((e) => setError(e.message)), 0);
    const resize = () => setPortrait(window.innerWidth < 640);
    window.addEventListener('resize', resize);
    return () => {
      window.removeEventListener('resize', resize);
      window.clearTimeout(timer);
    };
  }, [load]);
  useEffect(() => {
    if (!settings?.url || busy || editing) return;
    const poll = () => {
      if (!document.hidden) void refresh();
    };
    const timer = window.setInterval(poll, 10000);
    document.addEventListener('visibilitychange', poll);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [settings?.url, busy, editing, refresh]);

  if (!settings)
    return (
      <p className="p-6">
        {error || 'Loading Smart…'}{' '}
        {error && <button onClick={() => void load().catch((e) => setError(e.message))}>Retry</button>}
      </p>
    );
  const { profile, bindings } = settings;
  const names = profile?.rooms ?? areas.map((a) => a.name);
  const matches = names.map((name, i) => (profile ? matchArea(name, areas, bindings) : areas[i]));
  const current = matches[room];
  const devices = controls(current);
  const lights = matches.map((area) => controls(area).some((d) => d.id.startsWith('light.') && isOn(d)));
  const exterior = profile?.photos.find((p) => p.room == null);
  const photo = detail ? profile?.photos.find((p) => p.room === room) : level === 2 ? exterior : undefined;
  const view =
    profile?.views.find((v) => v.level === level && v.flat === flat && v.portrait === portrait) ??
    profile?.views.find((v) => v.level === level && v.flat === flat);
  const fixtures =
    photo?.devices?.map((f) => ({ ...f, entity: matchFixture(f, names[room], current, bindings) })) ?? [];
  function select(i: number) {
    setCommandError('');
    setRoom(i);
    setDetail(!!profile?.photos.some((p) => p.room === i));
  }
  function changeFloor(i: number) {
    setLevel(i);
    setDetail(false);
    setCommandError('');
    const pins = (i === 2 ? exterior : profile?.views.find((v) => v.level === i))?.pins;
    setRoom(pins?.[i === 2 ? Math.floor(pins.length / 2) : 0]?.id ?? 0);
  }
  async function toggle(items: Entity[], on: boolean) {
    if (busy || error) return;
    setBusy(true);
    setCommandError('');
    ++sequence.current;
    try {
      for (const d of items) await api.post('/api/smart/control', { id: d.id, on });
    } catch (e) {
      setCommandError((e as Error).message);
    } finally {
      await refresh();
      setBusy(false);
    }
  }
  const pins = photo?.pins ?? view?.pins ?? [];
  const ratio = photo ? 1672 / 941 : view ? view.bounds[2] / view.bounds[3] : 1;
  return (
    <section className="smart-page">
      <header>
        <div>
          <h1>Smart</h1>
          <small>
            {settings.url ? (error ? 'Offline' : areas.length + ' areas') : 'Home Assistant disconnected'}
          </small>
        </div>
        {profile && (
          <nav>
            {['First floor', 'Second floor', 'Exterior'].map((label, i) => (
              <button key={label} aria-pressed={level === i} onClick={() => changeFloor(i)}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="smart-tools">
          {detail ? (
            <button onClick={() => setDetail(false)}>Back</button>
          ) : (
            view && (
              <>
                <button onClick={() => setFlat(!flat)}>{flat ? '3D view' : 'Top view'}</button>
                <button aria-pressed={labels} onClick={() => setLabels(!labels)}>
                  Labels
                </button>
              </>
            )
          )}
          <button onClick={() => setEditing(true)}>{settings.url ? 'Settings' : 'Connect'}</button>
        </div>
      </header>
      {(error || commandError) && (
        <p role="alert">
          {error || commandError} <button onClick={() => void refresh()}>Retry sync</button>
        </p>
      )}
      {profile && (view || photo) ? (
        <div ref={measure} className="smart-stage">
          <div
            className="smart-model"
            style={{ aspectRatio: ratio, width: '100%', maxWidth: stageHeight * ratio }}
          >
            {photo ? (
              <>
                <img src={photo.image} alt={photo.name} />
                {fixtures.map((f) => (
                  <div key={f.name}>
                    {isOn(f.entity) && <img className="smart-effect" src={f.overlay} alt="" />}
                    <button
                      className="smart-pin"
                      aria-pressed={isOn(f.entity)}
                      style={{ left: f.x + '%', top: f.y + '%' }}
                      disabled={busy || !!error}
                      onClick={() =>
                        f.entity && controllable(f.entity)
                          ? void toggle([f.entity], !isOn(f.entity))
                          : setEditing(true)
                      }
                    >
                      {f.name} · {f.entity ? f.entity.state : 'Set up'}
                    </button>
                  </div>
                ))}
              </>
            ) : (
              view && <Floor view={view} active={room} lights={lights} select={select} />
            )}
            {(labels || photo) &&
              pins.map((p) => {
                const readings = matches[p.id]?.entities
                  .filter((d) => d.id.startsWith('sensor.') && Number.isFinite(Number(d.state)))
                  .slice(0, 2);
                return (
                  <button
                    className="smart-pin"
                    key={p.id}
                    aria-label={names[p.id]}
                    aria-pressed={room === p.id}
                    style={{ left: p.x + '%', top: p.y + '%' }}
                    onClick={() => select(p.id)}
                  >
                    <i className={lights[p.id] ? 'lit' : ''} />
                    <span>{names[p.id]}</span>
                    {!!readings?.length && !flat && !photo && (
                      <small>{readings.map((d) => d.state + d.unit).join(' · ')}</small>
                    )}
                  </button>
                );
              })}
          </div>
        </div>
      ) : (
        <div className="smart-welcome">
          {areas.length ? (
            <>
              {areas.map((a, i) => (
                <button key={a.id} aria-pressed={room === i} onClick={() => select(i)}>
                  {a.name}
                </button>
              ))}
            </>
          ) : (
            <>
              <h2>{settings.url ? 'No areas available' : 'Set up your home'}</h2>
              <p>
                Connect Home Assistant to browse areas and import your private floor plan for the 3D view.
              </p>
              <button onClick={() => setEditing(true)}>Smart settings</button>
            </>
          )}
        </div>
      )}
      {!!names.length && (
        <aside>
          <div>
            <select
              aria-label="Room"
              value={room}
              onChange={(e) => {
                const i = Number(e.target.value);
                setLevel(profile?.views.find((v) => v.pins.some((p) => p.id === i))?.level ?? 0);
                select(i);
              }}
            >
              {names.map((name, i) => (
                <option key={name} value={i}>
                  {name}
                </option>
              ))}
            </select>
            <small>
              {current
                ? devices.filter(isOn).length + ' of ' + devices.length + ' devices on'
                : 'No linked area'}
            </small>
            {devices.some(isOn) && (
              <button disabled={busy || !!error} onClick={() => void toggle(devices.filter(isOn), false)}>
                Room off
              </button>
            )}
          </div>
          <div className="smart-devices">
            {!devices.length && (
              <button onClick={() => setEditing(true)}>
                {current ? 'No lights, switches or fans · Settings' : 'Link area'}
              </button>
            )}
            {devices.map((d) => (
              <button
                key={d.id}
                role="switch"
                aria-checked={isOn(d)}
                disabled={!controllable(d) || busy || !!error}
                onClick={() => void toggle([d], !isOn(d))}
              >
                <small>
                  {d.id.split('.')[0]} · {d.state}
                </small>
                {d.name}
              </button>
            ))}
          </div>
        </aside>
      )}
      {editing && (
        <SmartSettings
          key={settings.url + JSON.stringify(bindings)}
          settings={settings}
          areas={areas}
          close={() => setEditing(false)}
          reload={load}
        />
      )}
    </section>
  );
}
