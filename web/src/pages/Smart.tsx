import { laundryReadings, reading, roomTemperature, temperatureSensors } from '../components/smart/readings';
import { sceneImage } from '../components/smart/daylight';
import { useDaylight } from '../components/smart/useDaylight';
import { useCallback, useLayoutEffect, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useHousePhoto } from '../hooks/useHousePhoto';
import { useMediaQuery } from '../hooks/useIsMobile';
import { christmasEnabled, christmasSource } from '../components/smart/christmas';
import { SmartTool } from '../components/smart/SmartTool';
import { FloorCaption, TeslaCharger } from '../components/smart/SmartParts';
import { PhotoScene } from '../components/smart/PhotoScene';
import { RoomPanel } from '../components/smart/RoomPanel';
import { SmartMarkers } from '../components/smart/SmartMarkers';
import { floorLayout, fitFloor } from '../components/smart/floorLayout';
import { Floor } from '../components/smart/Floor';
import { SmartSettings } from '../components/smart/SmartSettings';
import { withinView } from '../components/smart/markers';
import { HouseStrip } from '../components/smart/HouseStrip';
import { RoomPicker } from '../components/smart/RoomPicker';
import { useSmartHome } from '../components/smart/useSmartHome';
import {
  deviceTitles,
  laundryRoom,
  controls,
  matchFixture,
  roomInventory,
  canControl,
  isOn,
  type Entity,
} from '../components/smart/model';
import { isTelemetry, teslaData } from '../components/smart/tesla';
import '../components/smart/styles/page.css';
import '../components/smart/styles/dialogs.css';
import '../components/smart/styles/house-settings.css';
import '../components/smart/styles/stage.css';
import '../components/smart/styles/screens.css';
import '../components/smart/styles/immersive.css';

/** The shape of every photo of the house. */
const PHOTO_RATIO = 1672 / 941;

export default function Smart() {
  const navigate = useNavigate();
  const wide = useMediaQuery('(min-width: 1001px)');
  const [panel, setPanel] = useState(true);
  const { sky } = useHousePhoto();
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
  const [inside, setInside] = useState(false);
  const [chosen, setChosen] = useState<number>();
  const [flat, setFlat] = useState(false);
  const [detail, setDetail] = useState(false);

  const [focusFloor, setFocusFloor] = useState<number>();
  const [labels, setLabels] = useState(true);
  const [stage, setStage] = useState({ width: 0, height: 0 });
  const [stageElement, setStageElement] = useState<HTMLDivElement | null>(null);
  const measure = useCallback((el: HTMLDivElement | null) => {
    setStageElement(el);
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setStage(entry.contentRect));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const view = detail ? chosen : inside ? 'plan' : 'outside';
  const wider = stage.width + 1 < stage.height * PHOTO_RATIO;
  useLayoutEffect(() => {
    // A narrower screen shows part of the picture. Start in the middle; a swipe looks around.
    if (wider) stageElement?.scrollTo({ left: (stageElement.clientHeight * PHOTO_RATIO - stageElement.clientWidth) / 2 });
  }, [stageElement, view, wider]);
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
  const readOnly = !admin && settings.mode === 'view';
  const lights = matches.map((area) => controls(area).some((d) => d.id.startsWith('light.') && isOn(d)));
  const lit = names.filter((_, i) => lights[i]);
  const photo = detail ? roomPhoto : outside ? exterior : undefined;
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
  const charger = <TeslaCharger tesla={tesla} />;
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
  /** Straight into a room, or to its place on the floor plan when it has no photo. */
  function goTo(i: number) {
    if (!profile?.photos.some((p) => p.room === i)) {
      setInside(true);
      setDetail(false);
      if (i !== chosen || detail) select(i);
      return;
    }
    setCommandError('');
    setPlacing(false);
    setDrawer(false);
    setChosen(i);
    setDetail(true);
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
    <section
      className="smart-page"
      data-plans={!photo && plans.length > 1}
      data-immersive={!!photo}
      data-front={front && !!photo}
      data-sky={sky}
    >
      <header>
        <div className="smart-heading">
          {detail ? (
            <SmartTool
              icon="back"
              label="Back"
              onClick={() => {
                setPlacing(false);
                setDetail(false);
              }}
            />
          ) : focused ? (
            <SmartTool icon="back" label="Both floors" onClick={() => setFocusFloor(undefined)} />
          ) : (
            exterior && inside
              ? <SmartTool icon="back" label="Outside" onClick={() => changeScene(false)} />
              : <SmartTool icon="back" label="Home" onClick={() => navigate('/')} />
          )}
          <div>
            <h1>{detail ? roomName : front && photo ? 'Our house' : profile && hasView ? 'Floor plan' : 'House'}</h1>
            <small>
              {!settings.connected
                ? 'Disconnected'
                : error
                  ? 'Offline'
                  : detail
                    ? climate(room) || (lights[room] ? 'Lights on' : 'Lights off')
                    : lit.length
                      ? `Lights on in ${lit.length === 1 ? lit[0] : `${lit.length} rooms`}`
                      : 'All lights are off'}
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
              <SmartTool icon="cube" label="3D view" pressed={!flat} onClick={() => setFlat(false)} />
              <SmartTool icon="plan" label="Top view" pressed={flat} onClick={() => setFlat(true)} />
              <SmartTool icon="labels" label="Labels" pressed={labels} onClick={() => setLabels(!labels)} />
            </>
          )}
          {admin && settings.connected && (photo || placing) && (
            <SmartTool
              icon={placing ? 'done' : 'add'}
              label={placing ? 'Done' : 'Place icons'}
              onClick={() => {
                setDrawer(false);
                setPlacing(!placing);
              }}
            />
          )}
          {!!names.length && <SmartTool icon="controls" label="Controls" pressed={wide ? panel : undefined} onClick={() => (wide ? setPanel(!panel) : setDrawer(true))} />}
          {admin && (
            <SmartTool
              icon="settings"
              label={settings.connected ? 'Settings' : 'Connect'}
              onClick={() => { if (settings.connected) setEditing(true); else navigate('/integrations/home-assistant'); }}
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
          <div ref={measure} className="smart-stage" {...(photo && wider ? { 'data-pan': true, tabIndex: 0, role: 'region', 'aria-label': 'The picture, which scrolls sideways' } : {})} data-fitted={!!layout || !!zoom}>
            {layout &&
              !placing &&
              plans.map((view) => (
                <FloorCaption
                  key={'zoom' + view.level}
                  view={view}
                  flat={flat}
                  place={layout[view.level]}
                  stageHeight={stage.height}
                  open={() => {
                    setFocusFloor(view.level);
                    if (!view.pins.some((p) => p.id === room)) setChosen(view.pins[0]?.id);
                  }}
                />
              ))}
            {(photo ? [undefined] : floors).map((view) => {
              const ratio = view ? view.bounds[2] / view.bounds[3] : PHOTO_RATIO;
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
                    ...(photo ? ({ '--ratio': ratio } as CSSProperties) : split && layout ? layout[view.level] : (zoom ?? { maxWidth: stage.height * ratio })),
                  }}
                >
                  {photo ? (
                    <PhotoScene
                      photo={photo}
                      daylight={daylight}
                      dim={
                        detail &&
                        photo.name === 'Garage' &&
                        devices.some((d) => d.id.startsWith('light.')) &&
                        !lights[room]
                      }
                      garland={showChristmas && christmasOn}
                      onEnter={front && !placing ? () => changeScene(true) : undefined}
                      fixtures={fixtures}
                      canUse={(d) => allowed(d) && !Object.hasOwn(pending, d.id)}
                      admin={admin}
                      onToggle={(d) => void toggle([d], !isOn(d))}
                      onSetUp={() => {
                        setSetupRoom(roomName);
                        setEditing(true);
                      }}
                    >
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
                    </PhotoScene>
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
                          style={{ left: p.x + '%', top: withinView(p.y) }}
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
                    : 'An admin can set up Home Assistant.'}
                </p>
                {admin && !settings.connected && <button onClick={() => navigate('/integrations/home-assistant')}>Connect Home Assistant</button>}
                {admin && <button onClick={() => setEditing(true)}>House settings</button>}
              </>
            )}
          </div>
        )}
        {drawer && (
          <button aria-label="Close controls" className="smart-scrim" onClick={() => setDrawer(false)} />
        )}
        {!!names.length && !(placing && photo) && (!wide || panel) && (
          <RoomPanel
            open={drawer}
            onClose={() => (wide ? setPanel(false) : setDrawer(false))}
            place={
              detail
                ? 'Room view'
                : level === 2
                  ? 'Exterior'
                  : !profile
                    ? 'Home Assistant'
                    : level === 0
                      ? 'First floor'
                      : 'Second floor'
            }
            room={room}
            roomName={roomName}
            names={names}
            hasArea={!!current}
            climate={climate(room)}
            climateSource={temperature(room)?.name}
            outsideRooms={front ? (exterior?.pins ?? []) : []}
            photo={!detail && roomPhoto ? sceneImage(roomPhoto, daylight) : undefined}
            devices={devices}
            titles={titles}
            laundry={laundry}
            hiddenCount={hiddenDevices.length}
            christmas={
              showChristmas && !front
                ? {
                    title: christmasTitle,
                    note: linked
                      ? bindings['label:' + linked.id] || linked.name
                      : source.id
                        ? 'Unavailable'
                        : 'Visual only',
                    on: christmasOn,
                    disabled: christmasDisabled,
                    onToggle: toggleChristmas,
                  }
                : undefined
            }
            charger={showConnector && !roomPhoto ? charger : undefined}
            shownElsewhere={showChristmas ? linked?.id : undefined}
            hasOtherControls={showChristmas || showConnector}
            admin={admin}
            settings={settings}
            pending={pending}
            toggle={toggle}
            onPickRoom={() => setPicking(true)}
            onSelect={select}
            onOpenPhoto={openRoom}
            onManageHidden={() => {
              setSetupRoom(roomName);
              setSetupPanel('hidden');
              setEditing(true);
            }}
            onSetUp={() => setEditing(true)}
          />
        )}
      </div>
      {profile && hasView && !placing && profile.photos.length > 0 && (
        <HouseStrip
          photos={profile.photos}
          names={names}
          lights={lights}
          daylight={daylight}
          here={detail ? room : front && photo ? 'outside' : 'plan'}
          hasPlan={plans.length > 0}
          onOutside={() => changeScene(false)}
          onRoom={goTo}
          onPlan={() => changeScene(true)}
        />
      )}
      {picking && (
        <RoomPicker
          names={names}
          room={room}
          matches={matches}
          close={() => setPicking(false)}
          select={(i) => {
            goTo(i);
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
