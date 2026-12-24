import { laundryReadings, reading, roomTemperature, temperatureSensors } from '../components/smart/readings';
import { sceneImage } from '../components/smart/daylight';
import { useDaylight } from '../components/smart/useDaylight';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { christmasEnabled, christmasSource } from '../components/smart/christmas';
import { christmasFixtureY, christmasSceneSrc } from '../components/smart/christmasScene';
import { Flurry, Twinkle } from '../components/christmas/magic';
import { isLivingRoomName } from '../lib/christmas';
import { useChristmasSeason } from '../hooks/useChristmasHome';
import '../components/christmas/christmas.css';
import { SmartMarkers } from '../components/smart/SmartMarkers';
import { floorLayout, fitFloor } from '../components/smart/floorLayout';
import { Floor } from '../components/smart/Floor';
import { SmartSettings } from '../components/smart/SmartSettings';
import { RoomPicker } from '../components/smart/RoomPicker';
import { useSmartHome } from '../components/smart/useSmartHome';
import {
  deviceTitles,
  laundryRoom,
  controls,
  matchFixture,
  roomInventory,
  canControl,
  type Entity,
} from '../components/smart/model';
import { isTelemetry, teslaData } from '../components/smart/tesla';
import './Smart.css';

const isOn = (d?: Entity) => d?.state === 'on';

const toolIcons = {
  back: 'M20 12H4m7-7-7 7 7 7',
  cube: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5m-9 5v10',
  plan: 'M3 3h18v18H3zM12 3v8m0 4v6m0-11h4m5 0h-1M3 14h5',
  labels: 'M3 4h9l10 10-8 8L3 11V4Zm5 3a1.3 1.3 0 1 0 0 2.6A1.3 1.3 0 1 0 8 7Z',
  add: 'M15 19h7m-3.5-3.5v7M19 10a7 7 0 1 0-14 0c0 4 7 11 7 11l2-2.3M15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  done: 'M4 12l5 5L20 6',
  controls: 'M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zM13 14h4v6h-4z',
  settings:
    'M10 2h4l.7 2.4 2.2 1.3 2.5-.6 2 3.5-1.8 1.8v3.2l1.8 1.8-2 3.5-2.5-.6-2.2 1.3L14 22h-4l-.7-2.4-2.2-1.3-2.5.6-2-3.5 1.8-1.8v-3.2L2.6 8.6l2-3.5 2.5.6 2.2-1.3L10 2ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
};

function Tool({
  icon,
  label,
  pressed,
  onClick,
}: {
  icon: keyof typeof toolIcons;
  label: string;
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      className={'smart-tool tool-' + icon}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <svg
        width="20"
        height="20"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d={toolIcons[icon]} />
      </svg>
      {icon !== 'settings' && (
        <span>
          {icon === 'cube'
            ? '3D'
            : icon === 'plan'
              ? 'Top'
              : icon === 'back' && label === 'Both floors'
                ? 'Floors'
                : label}
        </span>
      )}
    </button>
  );
}

export default function Smart() {
  const [params] = useSearchParams();
  const christmas = useChristmasSeason();
  const [chargerOpen, setChargerOpen] = useState(true);
  const [decorations, setDecorations] = useState<Record<string, boolean>>({});
  const [placing, setPlacing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [setupPanel, setSetupPanel] = useState<'christmas' | 'hidden'>();
  const [setupRoom, setSetupRoom] = useState<string>();
  const [picking, setPicking] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const {
    settings,
    live,
    areas,
    admin,
    load,
    saveMarker,
    refresh,
    toggle,
    pending,
    error,
    commandError,
    setCommandError,
  } = useSmartHome(editing);
  const daylight = useDaylight(!!settings?.profile?.photos.some((p) => p.dayImage));
  const [inside, setInside] = useState(() => params.get('inside') === '1' || params.get('living') === '1');
  const [chosen, setChosen] = useState<number>();
  const [flat, setFlat] = useState(false);
  const [detail, setDetail] = useState(() => params.get('living') === '1');
  const [sceneFailed, setSceneFailed] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (!settings?.profile) return;
    if (params.get('living') === '1') {
      const living = settings.profile.rooms.findIndex(isLivingRoomName);
      if (living >= 0) {
        setInside(true);
        setChosen(living);
        setDetail(true);
      }
    } else if (params.get('inside') === '1') {
      setInside(true);
    }
  }, [settings, params]);
  const [focusFloor, setFocusFloor] = useState<number>();
  const [labels, setLabels] = useState(true);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setStage(entry.contentRect));
    observer.observe(el);
    return () => observer.disconnect();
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
  const exterior = profile?.photos.find((p) => p.room == null);
  const outside = !!exterior && !inside;
  const room = chosen ?? (outside ? exterior.pins[Math.floor(exterior.pins.length / 2)]?.id : undefined) ?? 0;
  const roomPhoto = profile?.photos.find((p) => p.room === room);
  const level = outside ? 2 : (profile?.views.find((v) => v.pins.some((p) => p.id === room))?.level ?? 0);
  const matches = roomInventory(names, areas, bindings);
  const allowed = (d: Entity) => canControl(d, admin, settings);
  const current = matches[room];
  const devices = controls(current);
  const sensors = temperatureSensors(areas);
  const temperature = (i: number) => roomTemperature(names[i], matches[i], sensors, bindings);
  const climate = (i: number) =>
    [reading(temperature(i)), reading(matches[i]?.entities.find((d) => d.kind === 'humidity'))]
      .filter(Boolean)
      .join(' · ');
  const laundry = laundryReadings(current);
  const hiddenDevices = admin
    ? areas.flatMap((a) =>
        a.entities.filter(
          (d) =>
            !isTelemetry(d) &&
            bindings['hide:' + d.id] === '1' &&
            (bindings['room:' + d.id] ||
              laundryRoom(names, a, d) ||
              (a.id && current?.id === a.id && names[room])) === names[room],
        ),
      )
    : [];
  const titles = deviceTitles(devices, names[room], bindings);
  const active = devices.filter((d) => isOn(d) && allowed(d) && !Object.hasOwn(pending, d.id));
  const readOnly = !admin && settings.mode === 'view';
  const lights = matches.map((area) => controls(area).some((d) => d.id.startsWith('light.') && isOn(d)));
  const photo = detail ? roomPhoto : outside ? exterior : undefined;
  const holidayScene = christmas.active;
  const morning = christmas.mode === 'day';
  const sceneDaylight = holidayScene ? morning : daylight;
  const holidaySrc = holidayScene ? christmasSceneSrc(photo, photo?.room != null ? names[photo.room] : photo?.name, christmas.mode) : undefined;
  const photoSrc = photo ? (holidaySrc && !sceneFailed[holidaySrc] ? holidaySrc : sceneImage(photo, sceneDaylight)) : '';
  const christmasLiving = holidayScene && !!photo && (isLivingRoomName(photo.name) || (photo.room != null && isLivingRoomName(names[photo.room])));
  const portrait =
    focusFloor !== undefined ? stage.width < stage.height * 0.92 : flat && stage.width < stage.height * 0.8;
  const plans = [0, 1]
    .map(
      (i) =>
        profile?.views.find((v) => v.level === i && v.flat === flat && v.portrait === portrait) ??
        profile?.views.find((v) => v.level === i && v.flat === flat),
    )
    .filter((v) => !!v);
  const focused = plans.find((v) => v.level === focusFloor);
  const floors = focused ? [focused] : plans;
  const layout = !photo ? floorLayout(floors, stage.width, stage.height) : undefined;
  const zoom = !photo && focused ? fitFloor(focused, stage.width, stage.height) : undefined;
  const hasView = !!photo || floors.length > 0;
  const roomName = names[room];
  const seasonal = christmasEnabled(profile, bindings);
  const front = level === 2 && !detail;
  const seasonalSource = (name?: string) => christmasSource(name, matches, names, bindings, areas);
  const source = seasonalSource(front ? undefined : roomName);
  const showChristmas = seasonal && source.id !== 'hidden';
  function illuminated(s: ReturnType<typeof seasonalSource>) {
    return s.id ? isOn(s.entity) : !!decorations[s.key];
  }
  const holiday = seasonal ? names.map((n) => (illuminated(seasonalSource(n)) ? '1' : '0')).join('') : '';
  const linked = source.entity;
  const christmasOn = illuminated(source);
  const christmasTitle = front ? 'Front Christmas lights' : 'Christmas lights';
  const christmasDisabled =
    readOnly || (!!source.id && (!linked || !allowed(linked) || Object.hasOwn(pending, linked.id)));
  function toggleChristmas() {
    if (linked) void toggle([linked], !christmasOn);
    else if (!source.id) setDecorations((prev) => ({ ...prev, [source.key]: !prev[source.key] }));
  }
  const tesla = teslaData(live ? areas : [], bindings);
  const showConnector = roomName?.toLowerCase() === 'garage' && tesla.visible;
  const charger = (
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
  const fixtures =
    photo?.devices?.flatMap((f) => {
      const entity = matchFixture(f, roomName, current, bindings);
      const appliance = laundry.find((a) => a.name.toLowerCase() === f.name.toLowerCase());
      const hidden = bindings[roomName + '/' + f.name] === '';
      const setup =
        admin &&
        !hidden &&
        !matchFixture(f, roomName, { id: '', name: roomName, entities: hiddenDevices }, bindings);
      if (hidden || (!entity && !setup && !appliance)) return [];
      return [{ ...f, entity, appliance }];
    }) ?? [];
  function openRoom() {
    setPlacing(false);
    setDrawer(false);
    setDetail(true);
  }
  function select(i: number) {
    setCommandError('');
    if (i === chosen && roomPhoto && !detail) {
      openRoom();
      return;
    }
    if (focused && !focused.pins.some((p) => p.id === i)) setFocusFloor(undefined);
    setChosen(i);
    setDetail(false);
    setDrawer(true);
  }
  function changeScene(enter: boolean) {
    setDrawer(false);
    setPlacing(false);
    setFocusFloor(undefined);
    setInside(enter);
    setChosen(undefined);
    setDetail(false);
    setCommandError('');
  }
  return (
    <section className={'smart-page' + (holidayScene ? ' smart-christmas-scene' : '')} data-plans={!photo && plans.length > 1}>
      <header>
        <div className="smart-heading">
          {detail ? (
            <Tool
              icon="back"
              label="Back"
              onClick={() => {
                setPlacing(false);
                setDetail(false);
              }}
            />
          ) : focused ? (
            <Tool icon="back" label="Both floors" onClick={() => setFocusFloor(undefined)} />
          ) : (
            exterior && inside && <Tool icon="back" label="Exterior" onClick={() => changeScene(false)} />
          )}
          <div>
            <h1>Smart</h1>
            <small>
              {settings.connected
                ? error
                  ? 'Offline'
                  : areas.filter((a) => a.id).length + ' areas'
                : 'Disconnected'}
            </small>
          </div>
        </div>
        {front && (showChristmas || admin) && !placing && (
          <div className="front-lights">
            {showChristmas && (
              <button
                role="switch"
                aria-label={christmasTitle}
                aria-checked={christmasOn}
                disabled={christmasDisabled}
                onClick={toggleChristmas}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinejoin="round"
                >
                  <path d="M12 2 5 11h3l-5 8h18l-5-8h3ZM12 19v4" />
                </svg>
                Christmas lights
                <i />
              </button>
            )}
            {admin && (
              <button
                className="link-lights"
                onClick={() => {
                  setSetupPanel('christmas');
                  setEditing(true);
                }}
              >
                {!showChristmas
                  ? 'Set up Christmas lights'
                  : linked
                    ? 'Edit switch'
                    : source.id
                      ? 'Relink switch'
                      : 'Link switch'}
              </button>
            )}
          </div>
        )}
        <div className="smart-tools" role="group" aria-label="Smart controls">
          {!photo && !!floors.length && !placing && (
            <>
              <Tool icon="cube" label="3D view" pressed={!flat} onClick={() => setFlat(false)} />
              <Tool icon="plan" label="Top view" pressed={flat} onClick={() => setFlat(true)} />
              <Tool icon="labels" label="Labels" pressed={labels} onClick={() => setLabels(!labels)} />
            </>
          )}
          {admin && settings.connected && (photo || placing) && (
            <Tool
              icon={placing ? 'done' : 'add'}
              label={placing ? 'Done' : 'Place icons'}
              onClick={() => {
                setDrawer(false);
                setPlacing(!placing);
              }}
            />
          )}
          {!!names.length && <Tool icon="controls" label="Controls" onClick={() => setDrawer(true)} />}
          {admin && (
            <Tool
              icon="settings"
              label={settings.connected ? 'Settings' : 'Connect'}
              onClick={() => setEditing(true)}
            />
          )}
        </div>
      </header>
      {placing && (
        <div className="place-guide" role="status">
          Tap a spot to place an icon, or tap an existing icon to edit or move it.
        </div>
      )}
      {(error || commandError) && (
        <p role="alert">
          {error || commandError} <button onClick={() => void refresh()}>Retry sync</button>
        </p>
      )}
      <div className="smart-layout">
        {profile && hasView ? (
          <div ref={measure} className="smart-stage" data-fitted={!!layout || !!zoom}>
            {layout &&
              !placing &&
              plans.map((view) => (
                <button
                  key={'zoom' + view.level}
                  className={'floor-caption zoom-' + view.level}
                  data-flat={flat}
                  style={
                    flat
                      ? view.level === 0
                        ? { top: Math.max(4, layout[0].top - 31) }
                        : {
                            bottom: Math.max(
                              4,
                              stage.height -
                                layout[1].top -
                                (layout[1].width * view.bounds[3]) / view.bounds[2] -
                                31,
                            ),
                          }
                      : undefined
                  }
                  onClick={() => {
                    setFocusFloor(view.level);
                    if (!view.pins.some((p) => p.id === room)) setChosen(view.pins[0]?.id);
                  }}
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
              ))}
            {(photo ? [undefined] : floors).map((view) => {
              const ratio = view ? view.bounds[2] / view.bounds[3] : 1672 / 941;
              const split = !!view && floors.length > 1;
              const scene = view ? 'floor:' + view.level : detail ? 'room:' + roomName : 'exterior';
              const pins = front ? [] : (photo?.pins ?? view?.pins ?? []);
              return (
                <div
                  key={scene}
                  className={
                    'smart-model ' +
                    (front ? 'front-view ' : '') +
                    (split ? 'floor-pair floor-' + view.level : zoom ? 'floor-zoom' : '')
                  }
                  style={{
                    aspectRatio: ratio,
                    ...(split && layout ? layout[view.level] : (zoom ?? { maxWidth: stage.height * ratio })),
                  }}
                >
                  {photo ? (
                    <>
                      <img
                        src={photoSrc}
                        alt={photo.name}
                        onError={() => {
                          if (holidaySrc) setSceneFailed((prev) => ({ ...prev, [holidaySrc]: true }));
                        }}
                        className={
                          detail &&
                          photo.name === 'Garage' &&
                          devices.some((d) => d.id.startsWith('light.')) &&
                          !lights[room]
                            ? 'garage-dim'
                            : ''
                        }
                      />
                      {front && !placing && (
                        <button
                          className="house-hit"
                          aria-label="Open floor plans"
                          onClick={() => changeScene(true)}
                        />
                      )}
                      {holidayScene && front && !placing && (
                        <div className={'front-effects' + (christmasOn ? '' : ' dim')}>
                          <Twinkle
                            front={christmasOn}
                            tree={(() => {
                              const living = names.find(isLivingRoomName);
                              return living ? illuminated(seasonalSource(living)) : false;
                            })()}
                          />
                          <Flurry active={!window.matchMedia('(prefers-reduced-motion: reduce)').matches} />
                        </div>
                      )}
                      {showChristmas && christmasOn && (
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
                      {showConnector && detail && (
                        <div className="smart-wall">
                          {chargerOpen && charger}
                          <button
                            aria-label="Wall Connector details"
                            aria-expanded={chargerOpen}
                            onClick={() => setChargerOpen(!chargerOpen)}
                          >
                            <svg
                              viewBox="0 0 24 24"
                              width="18"
                              height="18"
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <path d="M14 1 4 14h7l-1 9 10-14h-7Z" />
                            </svg>
                          </button>
                        </div>
                      )}
                      {fixtures.map((f) => (
                        <div key={f.name} data-device={f.name}>
                          {isOn(f.entity) && <img className="smart-effect" src={f.overlay} alt="" />}
                          {f.appliance && !f.entity ? (
                            <div
                              className="smart-pin appliance-pin"
                              style={{ left: f.x + '%', top: christmasFixtureY(f.name, f.y, christmasLiving) + '%' }}
                            >
                              {f.name} · {f.appliance.value}
                            </div>
                          ) : (
                            <button
                              className="smart-pin"
                              aria-pressed={isOn(f.entity)}
                              style={{ left: f.x + '%', top: christmasFixtureY(f.name, f.y, christmasLiving) + '%' }}
                              disabled={
                                f.entity ? !allowed(f.entity) || Object.hasOwn(pending, f.entity.id) : !admin
                              }
                              onClick={() => {
                                if (f.entity) {
                                  if (allowed(f.entity)) void toggle([f.entity], !isOn(f.entity));
                                } else {
                                  setSetupRoom(roomName);
                                  setEditing(true);
                                }
                              }}
                            >
                              {f.name}
                              {f.appliance && f.entity?.id.startsWith('light.') ? ' light' : ''} ·{' '}
                              {f.entity ? f.entity.state : 'Set up'}
                            </button>
                          )}
                        </div>
                      ))}
                    </>
                  ) : (
                    !photo &&
                    view && (
                      <Floor
                        holiday={holiday}
                        home={tesla.home}
                        view={view}
                        active={room}
                        lights={lights}
                        select={select}
                      />
                    )
                  )}
                  {(labels || photo) &&
                    pins.map((p) => {
                      const readings = climate(p.id);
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
                          <span>
                            {split && stage.width < 950
                              ? names[p.id].replace(/^([A-Za-z]+) Room$/, '$1')
                              : names[p.id]}
                          </span>
                          {readings && !photo && <small>{readings}</small>}
                        </button>
                      );
                    })}
                  <SmartMarkers
                    rooms={matches}
                    currentRoom={roomName}
                    refresh={refresh}
                    key={scene + String(placing)}
                    scene={scene}
                    view={photo ? undefined : view}
                    admin={admin}
                    settings={settings}
                    areas={areas}
                    saveMarker={saveMarker}
                    placing={placing}
                    finish={() => setPlacing(false)}
                    toggle={toggle}
                    pending={pending}
                    commandError={commandError}
                  />
                </div>
              );
            })}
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
                {devices.length
                  ? devices.filter(isOn).length + ' of ' + devices.length + ' devices on'
                  : laundry.length
                    ? 'Cycle status'
                    : current
                      ? 'No visible controls'
                      : 'No linked area'}
                {readOnly && ' · View only'}
              </small>
              {climate(room) && (
                <div className="room-climate" title={temperature(room)?.name}>
                  {climate(room)}
                </div>
              )}
              {front && !!exterior?.pins.length && (
                <div className="outside-rooms" role="group" aria-label="Exterior rooms">
                  {exterior.pins.map((p) => (
                    <button key={p.id} aria-pressed={p.id === room} onClick={() => select(p.id)}>
                      {names[p.id]}
                    </button>
                  ))}
                </div>
              )}
              {!detail && roomPhoto && (
                <button className="room-view-link" onClick={openRoom}>
                  <img alt="" src={christmasSceneSrc(roomPhoto, roomName, christmas.mode) && holidayScene && !sceneFailed[christmasSceneSrc(roomPhoto, roomName, christmas.mode)!] ? christmasSceneSrc(roomPhoto, roomName, christmas.mode) : sceneImage(roomPhoto, sceneDaylight)} />
                  View room<span aria-hidden="true">↗</span>
                </button>
              )}
            </div>
            <div className="smart-devices">
              {laundry.map((item) => (
                <div key={item.kind} className="appliance-status">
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
              ))}
              {showChristmas && !front && (
                <button
                  role="switch"
                  aria-label={christmasTitle}
                  aria-checked={christmasOn}
                  disabled={christmasDisabled}
                  onClick={toggleChristmas}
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
                    {christmasTitle}
                    <small>
                      {linked
                        ? bindings['label:' + linked.id] || linked.name
                        : source.id
                          ? 'Unavailable'
                          : 'Visual only'}
                    </small>
                  </span>
                  <i />
                </button>
              )}
              {showConnector && !profile?.photos.some((p) => p.room === room) && charger}
              {!!hiddenDevices.length && (
                <button
                  className="hidden-devices"
                  onClick={() => {
                    setSetupRoom(roomName);
                    setSetupPanel('hidden');
                    setEditing(true);
                  }}
                >
                  Manage {hiddenDevices.length} hidden {hiddenDevices.length === 1 ? 'device' : 'devices'}
                </button>
              )}
              {!devices.length &&
                !hiddenDevices.length &&
                !laundry.length &&
                !showChristmas &&
                !showConnector && (
                  <div className="smart-empty">
                    <p>{current ? 'No visible devices' : 'No linked area'}</p>
                    {admin && <button onClick={() => setEditing(true)}>Assign devices</button>}
                  </div>
                )}
              {devices
                .filter((d) => !showChristmas || d.id !== linked?.id)
                .map((d) => {
                  const domain = d.id.split('.')[0];
                  const label = titles.get(d.id);
                  const locked = !admin && bindings['admin:' + d.id] === '1';
                  return (
                    <button
                      key={d.id}
                      role="switch"
                      title={bindings['label:' + d.id] || d.name}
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
                        <span className="device-title">{label}</span>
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
            setInside(true);
            select(i);
          }}
        />
      )}
      {editing && admin && (
        <SmartSettings
          initialRoom={setupRoom}
          initialPanel={setupPanel}
          placeOnFloor={
            !photo && floors.length && settings.connected
              ? () => {
                  setDrawer(false);
                  setPlacing(true);
                  setEditing(false);
                  setSetupPanel(undefined);
                  setSetupRoom(undefined);
                }
              : undefined
          }
          settings={settings}
          areas={areas}
          close={() => {
            setEditing(false);
            setSetupRoom(undefined);
            setSetupPanel(undefined);
          }}
          reload={load}
        />
      )}
    </section>
  );
}
