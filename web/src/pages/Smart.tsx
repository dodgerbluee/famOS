import { useCallback, useState, useEffect } from 'react';
import { Floor } from '../components/smart/Floor';
import { SmartSettings } from '../components/smart/SmartSettings';
import { RoomPicker } from '../components/smart/RoomPicker';
import { useSmartHome } from '../components/smart/useSmartHome';
import { controls, matchFixture, roomInventory, canControl, type Entity } from '../components/smart/model';
import { teslaData } from '../components/smart/tesla';
import './Smart.css';

const isOn = (d?: Entity) => d?.state === 'on';

export default function Smart() {
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const {
    settings,
    live,
    areas,
    admin,
    load,
    refresh,
    toggle,
    pending,
    error,
    commandError,
    setCommandError,
  } = useSmartHome(editing);
  const [level, setLevel] = useState(0);
  const [room, setRoom] = useState(0);
  const [flat, setFlat] = useState(false);
  const [detail, setDetail] = useState(false);

  const [labels, setLabels] = useState(true);
  const [portrait, setPortrait] = useState(window.innerWidth < 640);
  const [stageHeight, setStageHeight] = useState(0);
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setStageHeight(entry.contentRect.height));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const resize = () => setPortrait(window.innerWidth < 640);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  if (!settings)
    return (
      <div className="p-6">
        {error || 'Loading Smart…'}
        {error && <button onClick={() => window.location.reload()}>Retry</button>}
      </div>
    );
  const { profile, bindings } = settings;
  const names = profile?.rooms ?? areas.filter((a) => a.id).map((a) => a.name);
  const matches = roomInventory(names, areas, bindings);
  const allowed = (d: Entity) => canControl(d, admin, settings);
  const current = matches[room];
  const devices = controls(current);
  const active = devices.filter((d) => isOn(d) && allowed(d) && !Object.hasOwn(pending, d.id));
  const readOnly = !admin && settings.mode === 'view';
  const lights = matches.map((area) => controls(area).some((d) => d.id.startsWith('light.') && isOn(d)));
  const exterior = profile?.photos.find((p) => p.room == null);
  const photo = detail ? profile?.photos.find((p) => p.room === room) : level === 2 ? exterior : undefined;
  const view =
    profile?.views.find((v) => v.level === level && v.flat === flat && v.portrait === portrait) ??
    profile?.views.find((v) => v.level === level && v.flat === flat);
  const roomName = names[room];
  const tesla = teslaData(live ? areas : [], bindings);
  const showConnector = roomName?.toLowerCase() === 'garage' && tesla.visible;
  const fixtures =
    photo?.devices?.map((f) => ({ ...f, entity: matchFixture(f, names[room], current, bindings) })) ?? [];
  function select(i: number) {
    setCommandError('');
    setRoom(i);
    setDrawer(!profile?.photos.some((p) => p.room === i));
    setDetail(!!profile?.photos.some((p) => p.room === i));
  }
  function changeFloor(i: number) {
    setDrawer(false);
    setLevel(i);
    setDetail(false);
    setCommandError('');
    const pins = (i === 2 ? exterior : profile?.views.find((v) => v.level === i))?.pins;
    setRoom(pins?.[i === 2 ? Math.floor(pins.length / 2) : 0]?.id ?? 0);
  }
  const pins = photo?.pins ?? view?.pins ?? [];
  const ratio = photo ? 1672 / 941 : view ? view.bounds[2] / view.bounds[3] : 1;
  return (
    <section className="smart-page">
      <header>
        <div>
          <h1>Smart</h1>
          <small>
            {settings.connected
              ? error
                ? 'Offline'
                : areas.filter((a) => a.id).length + ' areas'
              : 'Home Assistant disconnected'}
          </small>
        </div>
        {profile && (
          <nav>
            {(
              [
                ['Exterior', 2],
                ['First floor', 0],
                ['Second floor', 1],
              ] as const
            ).map(([label, i]) => (
              <button key={label} aria-pressed={level === i} onClick={() => changeFloor(i)}>
                {label}
              </button>
            ))}
          </nav>
        )}
        <div className="smart-tools">
          {!!names.length && (
            <button className="smart-open" onClick={() => setDrawer(true)}>
              Controls
            </button>
          )}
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
          {admin && (
            <button onClick={() => setEditing(true)}>{settings.connected ? 'Settings' : 'Connect'}</button>
          )}
        </div>
      </header>
      {(error || commandError) && (
        <p role="alert">
          {error || commandError} <button onClick={() => void refresh()}>Retry sync</button>
        </p>
      )}
      <div className="smart-layout">
        {profile && (view || photo) ? (
          <div ref={measure} className="smart-stage">
            <div
              className="smart-model"
              style={{ aspectRatio: ratio, width: '100%', maxWidth: stageHeight * ratio }}
            >
              {photo ? (
                <>
                  <img
                    src={photo.image}
                    alt={photo.name}
                    className={
                      detail &&
                      photo.name === 'Garage' &&
                      devices.some((d) => d.id.startsWith('light.')) &&
                      !lights[room]
                        ? 'garage-dim'
                        : ''
                    }
                  />
                  {fixtures
                    .filter((f) => f.entity || (!bindings[roomName + '/' + f.name] && admin))
                    .map((f) => (
                      <div key={f.name}>
                        {isOn(f.entity) && <img className="smart-effect" src={f.overlay} alt="" />}
                        <button
                          className="smart-pin"
                          aria-pressed={isOn(f.entity)}
                          style={{ left: f.x + '%', top: f.y + '%' }}
                          disabled={
                            f.entity ? !allowed(f.entity) || Object.hasOwn(pending, f.entity.id) : !admin
                          }
                          onClick={() =>
                            f.entity && allowed(f.entity)
                              ? void toggle([f.entity], !isOn(f.entity))
                              : setEditing(true)
                          }
                        >
                          {f.name} · {f.entity ? f.entity.state : admin ? 'Set up' : 'Unlinked'}
                        </button>
                      </div>
                    ))}
                </>
              ) : (
                view && <Floor home={tesla.home} view={view} active={room} lights={lights} select={select} />
              )}
              {(labels || photo) &&
                pins.map((p) => {
                  const readings = matches[p.id]?.entities
                    .filter(
                      (d) => ['temperature', 'humidity'].includes(d.kind) && Number.isFinite(Number(d.state)),
                    )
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
            {names.length ? (
              <>
                {names.map((name, i) => (
                  <button key={i} aria-pressed={room === i} onClick={() => select(i)}>
                    {name}
                  </button>
                ))}
              </>
            ) : (
              <>
                <h2>{settings.connected ? 'No areas available' : 'Set up your home'}</h2>
                <p>
                  {admin
                    ? 'Connect Home Assistant and import your private floor plan for the 3D view.'
                    : 'An admin can set up Home Assistant here.'}
                </p>
                {admin && <button onClick={() => setEditing(true)}>Smart settings</button>}
              </>
            )}
          </div>
        )}
        {drawer && (
          <button aria-label="Close controls" className="smart-scrim" onClick={() => setDrawer(false)} />
        )}
        {!!names.length && (
          <aside data-open={drawer}>
            <div className="smart-room-head">
              <button
                className="smart-close"
                aria-label="Close device panel"
                onClick={() => setDrawer(false)}
              >
                ×
              </button>
              <div className="smart-kicker">
                {detail
                  ? 'Room view'
                  : level === 2
                    ? 'Exterior'
                    : !profile
                      ? 'Home Assistant'
                      : level === 0
                        ? 'First floor'
                        : 'Second floor'}
              </div>
              <button
                className="room-heading"
                onClick={() => setPicking(true)}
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
                {current
                  ? devices.filter(isOn).length + ' of ' + devices.length + ' devices on'
                  : 'No linked area'}
                {readOnly && ' · View only'}
              </small>
            </div>
            <div className="smart-devices">
              {showConnector && (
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
              )}
              {!devices.length && !showConnector && (
                <div className="smart-empty">
                  <p>{current ? 'No visible devices' : 'No linked area'}</p>
                  {admin && <button onClick={() => setEditing(true)}>Assign devices</button>}
                </div>
              )}
              {devices.map((d) => {
                const domain = d.id.split('.')[0];
                const label = bindings['label:' + d.id] || d.name;
                const locked = !admin && bindings['admin:' + d.id] === '1';
                return (
                  <button
                    key={d.id}
                    role="switch"
                    aria-label={label}
                    aria-checked={isOn(d)}
                    aria-busy={Object.hasOwn(pending, d.id)}
                    disabled={!allowed(d) || Object.hasOwn(pending, d.id)}
                    onClick={() => void toggle([d], !isOn(d))}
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
                          d={
                            domain === 'light'
                              ? 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4'
                              : domain === 'fan'
                                ? 'M12 10C4-1 19 0 14 10M14 12c12-7 9 8 0 2M12 14C18 26 3 23 10 14M10 12C-2 18 1 3 10 10M10 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0'
                                : 'M12 2v9M6 5a9 9 0 1 0 12 0'
                          }
                        />
                      </svg>
                    </span>
                    <span>
                      {label}
                      <small>{locked ? 'Admins only' : d.state}</small>
                    </span>
                    <i />
                  </button>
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
        )}
      </div>
      {picking && (
        <RoomPicker
          names={names}
          room={room}
          matches={matches}
          close={() => setPicking(false)}
          select={(i) => {
            setLevel(profile?.views.find((v) => v.pins.some((p) => p.id === i))?.level ?? 0);
            select(i);
          }}
        />
      )}
      {editing && admin && (
        <SmartSettings settings={settings} areas={areas} close={() => setEditing(false)} reload={load} />
      )}
    </section>
  );
}
