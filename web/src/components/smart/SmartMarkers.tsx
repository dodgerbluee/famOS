import { askConfirm } from '../../lib/confirm';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { Dialog } from '../ui/Dialog';
import { Choose } from './Choose';
import { canControl, type Area, type Entity, type Settings, type View } from './model';
import {
  roomAtPoint,
  volumePercent,
  markerFrame,
  markerKinds,
  markersIn,
  soundControl,
  type Kind,
  type Marker,
} from './markers';

function Icon({ kind }: { kind: Kind }) {
  return (
    <svg
      aria-hidden="true"
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {kind === 'camera' ? (
        <>
          <rect x="2" y="6" width="13" height="12" rx="3" />
          <path d="m15 10 6-3v10l-6-3" />
        </>
      ) : kind === 'nanit' ? (
        <>
          <circle cx="12" cy="10" r="7" />
          <circle cx="12" cy="10" r="3" />
          <path d="M12 17v4M7 21h10" />
        </>
      ) : (
        <>
          <path d="M4 16V11a8 8 0 0 1 16 0v5M3 17h18v3H3zM9 9v4m3-6v8m3-6v4" />
        </>
      )}
    </svg>
  );
}

function Feed({ id, title, nanit }: { id: string; title: string; nanit: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const ref = useRef<HTMLImageElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Connecting…');
  useEffect(() => {
    const img = ref.current!;
    const video = videoRef.current!;
    let hls: import('hls.js').default | undefined;
    let generation = 0;
    let videoMode = false;
    const url = (import.meta.env.VITE_API_URL || '') + '/api/smart/camera?marker=' + encodeURIComponent(id);
    let timer: number,
      stream = true,
      failed = false;
    function clear() {
      window.clearTimeout(timer);
      generation++;
      videoMode = false;
      video.onplaying = null;
      video.onerror = null;
      hls?.destroy();
      hls = undefined;
      if (video.hasAttribute('src')) {
        video.removeAttribute('src');
        video.load();
      }
      video.style.display = 'none';
      img.style.display = '';
      img.onload = null;
      img.onerror = null;
      img.removeAttribute('src');
    }
    function start() {
      clear();
      if (document.hidden) return;
      setStatus('Connecting…');
      failed = false;
      stream = true;
      function load() {
        window.clearTimeout(timer);
        img.onload = () => {
          if (failed) return;
          window.clearTimeout(timer);
          setStatus(stream ? 'Camera stream' : 'Snapshots · refreshing every 2 seconds');
          if (!stream) timer = window.setTimeout(load, 2000);
        };
        img.onerror = fallback;
        timer = window.setTimeout(fallback, 10000);
        img.src = url + '&stream=' + (stream ? '1' : '0') + '&t=' + Date.now();
      }
      function fallback() {
        clear();
        if (stream) {
          stream = false;
          load();
        } else {
          failed = true;
          setStatus('Camera unavailable');
        }
      }
      if (!nanit) return load();
      const current = generation;
      videoMode = true;
      img.style.display = 'none';
      video.style.display = 'block';
      const source = url + '&hls=playlist.m3u8';
      function fallbackToImages() {
        if (generation !== current) return;
        clear();
        load();
      }
      video.onerror = fallbackToImages;
      timer = window.setTimeout(fallbackToImages, 25000);
      video.onplaying = () => {
        window.clearTimeout(timer);
        setStatus('Camera stream');
      };
      if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = source;
      } else {
        import('hls.js')
          .then(({ default: Hls }) => {
            if (generation !== current) return;
            if (!Hls.isSupported()) return fallbackToImages();
            hls = new Hls({
              manifestLoadPolicy: {
                default: {
                  ...Hls.DefaultConfig.manifestLoadPolicy.default,
                  maxTimeToFirstByteMs: 22000,
                  maxLoadTimeMs: 24000,
                },
              },
            });
            hls.on(Hls.Events.ERROR, (_, data) => {
              if (data.fatal) fallbackToImages();
            });
            hls.loadSource(source);
            hls.attachMedia(video);
          })
          .catch(fallbackToImages);
      }
    }
    const renew = window.setInterval(() => {
      if (!videoMode && stream && !failed) start();
    }, 44000);
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clear();
      window.clearInterval(renew);
      document.removeEventListener('visibilitychange', start);
    };
  }, [id, attempt, nanit]);
  return (
    <div className="smart-feed">
      <video ref={videoRef} aria-label={title} autoPlay muted playsInline controls />
      <img ref={ref} alt={title} />
      <footer>
        <span role="status">{status}</span>
        <button onClick={() => setAttempt(attempt + 1)}>Reconnect</button>
      </footer>
    </div>
  );
}

function Volume({
  source,
  markerKey,
  disabled,
  refresh,
}: {
  source: Entity;
  markerKey: string;
  disabled: boolean;
  refresh: () => Promise<void>;
}) {
  const reported = volumePercent(source);
  const [value, setValue] = useState<number>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const change = useRef<number | undefined>(undefined);
  async function commit() {
    const percent = change.current;
    change.current = undefined;
    if (disabled || pending || percent == null || reported === percent) {
      setValue(undefined);
      return;
    }
    setError('');
    setPending(true);
    try {
      await api.post('/api/smart/volume', { key: markerKey, id: source.id, percent });
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setValue(undefined);
      setPending(false);
    }
  }
  return (
    <div className="sound-volume">
      <label>
        Volume <output>{reported === undefined ? 'Unavailable' : (value ?? reported) + '%'}</output>
        <input
          type="range"
          aria-label="Volume"
          min="0"
          max="100"
          step="1"
          value={value ?? reported ?? 0}
          disabled={disabled || pending || reported === undefined}
          onChange={(e) => {
            change.current = e.target.valueAsNumber;
            setValue(change.current);
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerUp={() => void commit()}
          onKeyUp={() => void commit()}
          onBlur={() => void commit()}
          onPointerCancel={() => {
            change.current = undefined;
            setValue(undefined);
          }}
        />
      </label>
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

interface Props {
  refresh: () => Promise<void>;
  rooms: (Area | undefined)[];
  currentRoom: string;

  scene: string;
  view?: View;
  placing: boolean;
  finish: () => void;
  settings: Settings;
  areas: Area[];
  admin: boolean;
  saveMarker: (key: string, value: string | null) => Promise<void>;
  toggle: (items: Entity[], on: boolean) => Promise<void>;
  pending: Record<string, boolean>;
  commandError: string;
}

export function SmartMarkers({
  rooms,
  currentRoom,
  refresh,
  scene,
  view,
  placing,
  finish,
  settings,
  areas,
  admin,
  saveMarker,
  toggle,
  pending,
  commandError,
}: Props) {
  const { bindings } = settings;
  const entries = markersIn(scene, bindings);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<Marker>();
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const frame = markerFrame(view);
  const entities = [
    ...new Map(
      areas
        .flatMap((a) => a.entities)
        .filter((e) => bindings['hide:' + e.id] !== '1')
        .map((e) => [e.id, e]),
    ).values(),
  ];
  const current = entries.find((e) => e.key === selected)?.marker;
  const names = settings.profile?.rooms ?? [];
  function location(x: number, y: number) {
    if (!view) return currentRoom;
    const hit = roomAtPoint(view, x, y);
    return hit == null ? '' : names[hit];
  }
  const cameraRoom = draft?.room ?? currentRoom;
  const cameras = rooms[names.indexOf(cameraRoom)]?.entities.filter((d) => d.id.startsWith('camera.')) ?? [];
  const get = (id?: string) => entities.find((e) => e.id === id);
  const audio = get(current?.sound);
  const volume = get(current?.volume || audio?.volumeSource);
  function close() {
    setSelected('');
    setDraft(undefined);
    setMoving(false);
    setError('');
  }
  function place(x: number, y: number) {
    const point = frame?.store(x, y) ?? { x, y };
    if (!moving) setSelected('');
    setDraft({
      ...((moving && draft) || {
        scene,
        label: '',
        kind: 'camera',
        camera: '',
        light: '',
        sound: '',
        shared: false,
      }),
      ...point,
      room: location(x, y),
    });
    setMoving(false);
  }
  function source(field: 'light' | 'sound' | 'camera' | 'volume', title: string, domains: RegExp) {
    if (!draft) return;
    const options = field === 'camera' ? cameras : entities.filter((d) => domains.test(d.id));
    return (
      <div className="config-row room-config">
        <span>{title}</span>
        <Choose
          title={'Choose ' + title}
          value={draft[field] ?? ''}
          choices={[
            {
              value: '',
              label:
                field === 'volume'
                  ? 'Auto · ' + (get(get(draft.sound)?.volumeSource)?.name ?? 'No match')
                  : options.length
                    ? 'Unlinked'
                    : 'No matching entities',
            },
            ...options.map((e) => ({
              value: e.id,
              label: (bindings['label:' + e.id] || e.name) + ' · ' + e.id,
            })),
          ]}
          onChange={(id) => setDraft({ ...draft, ...(field === 'sound' ? { volume: '' } : {}), [field]: id })}
        />
      </div>
    );
  }
  async function save(remove = false) {
    if (!admin || !draft) return;
    setBusy(true);
    setError('');
    try {
      const key = selected || 'marker:' + Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
      const name = draft.kind === 'camera' ? entities.find((e) => e.id === draft.camera)?.name : undefined;
      await saveMarker(
        key,
        remove
          ? null
          : JSON.stringify({
              ...draft,
              label: draft.label.trim() || name || markerKinds[draft.kind],
            }),
      );
      close();
      finish();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function control(id: string, label: string) {
    if (!id) return null;
    const raw = entities.find((e) => e.id === id);
    const device = raw && soundControl(raw);
    const on = device?.state === 'on';
    return (
      <button
        role="switch"
        aria-checked={on}
        disabled={!device || !canControl(device, admin, settings) || Object.hasOwn(pending, id)}
        onClick={() => device && void toggle([device], !on)}
      >
        <span>{label}</span>
        <strong>{on ? 'On' : device?.state === 'off' ? 'Off' : 'Unavailable'}</strong>
      </button>
    );
  }
  return (
    <>
      {placing && admin && (
        <button
          className="marker-target"
          aria-label="Place icon here"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            place(
              e.detail === 0 ? 50 : (100 * (e.clientX - rect.left)) / rect.width,
              e.detail === 0 ? 50 : (100 * (e.clientY - rect.top)) / rect.height,
            );
          }}
        />
      )}
      {placing && moving && <span className="marker-moving">Tap the new location</span>}
      {entries.map(({ key, marker: m }) => {
        if (!admin && !m.shared) return null;
        if (
          !placing &&
          m.kind !== 'sound' &&
          (bindings['hide:' + m.camera] === '1' || (!admin && bindings['admin:' + m.camera] === '1'))
        )
          return null;
        const { x, y } = frame?.display(m.x, m.y) ?? m;
        return (
          <button
            key={key}
            className="smart-marker"
            data-kind={m.kind}
            style={{ left: 'clamp(18px,' + x + '%,100% - 18px)', top: 'clamp(18px,' + y + '%,100% - 18px)' }}
            aria-label={(placing ? 'Edit ' : 'Open ') + m.label}
            title={m.label}
            onClick={() => {
              setSelected(key);
              if (placing && admin) {
                const pos = frame?.display(m.x, m.y) ?? m;
                setDraft({
                  ...m,
                  room: view
                    ? location(pos.x, pos.y)
                    : scene === 'exterior'
                      ? m.room || currentRoom
                      : currentRoom,
                });
                setMoving(false);
              }
            }}
          >
            <Icon kind={m.kind} />
          </button>
        );
      })}
      {placing && admin && draft && !moving && (
        <Dialog
          className="smart-picker marker-settings"
          title={selected ? 'Edit icon' : 'Place icon'}
          keepsTyping
          busy={busy}
          onClose={close}
        >
          <fieldset disabled={busy}>
            <div className="marker-types">
              {(Object.keys(markerKinds) as Kind[]).map((kind) => (
                <button
                  key={kind}
                  aria-pressed={draft.kind === kind}
                  onClick={() =>
                    draft.kind !== kind &&
                    setDraft({
                      ...draft,
                      kind,
                      shared: false,
                      volume: '',
                      label: '',
                      camera: kind === 'sound' ? '' : draft.camera,
                      light: '',
                      sound: '',
                    })
                  }
                >
                  <Icon kind={kind} />
                  {markerKinds[kind]}
                </button>
              ))}
            </div>
            <label>
              Label
              <input
                value={draft.label}
                placeholder={markerKinds[draft.kind]}
                onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              />
            </label>
            {draft.kind === 'sound' ? (
              <>
                {source('light', 'Light', /^(light|switch)\./)}
                {source('sound', 'Sound', /^(media_player|switch)\./)}
                {draft.sound && source('volume', 'Volume', /^number\./)}
                <p>Link a night light and a sound machine separately. A media player uses play and stop.</p>
              </>
            ) : (
              <>
                {scene === 'exterior' && (
                  <div className="config-row room-config">
                    <span>Room</span>
                    <Choose
                      title="Camera room"
                      value={cameraRoom}
                      choices={(settings.profile?.photos.find((p) => p.room == null)?.pins ?? []).map(
                        (p) => ({ value: names[p.id], label: names[p.id] }),
                      )}
                      onChange={(room) => setDraft({ ...draft, room, camera: '' })}
                    />
                  </div>
                )}
                {source('camera', 'Camera', /^camera\./)}
                <p>
                  {!cameraRoom
                    ? 'Move the icon inside a room.'
                    : cameras.length
                      ? 'Showing cameras assigned to ' + cameraRoom + '.'
                      : 'No cameras in ' + cameraRoom + '. Assign one in Settings → Devices.'}
                </p>
              </>
            )}
            <label className="marker-share">
              <input
                type="checkbox"
                checked={draft.shared}
                onChange={(e) => setDraft({ ...draft, shared: e.target.checked })}
              />{' '}
              {draft.kind === 'sound' ? 'Show icon on kiosks' : 'Allow kiosks to view this camera'}
            </label>
            {error && <p role="alert">{error}</p>}
            <footer>
              {!!selected && (
                <button
                  onClick={async () => {
                    if (await askConfirm(`Remove ${draft.label || markerKinds[draft.kind]}?`, 'Remove', { message: 'The icon goes away. The devices it was linked to stay.' })) void save(true);
                  }}
                >
                  Remove
                </button>
              )}
              <button onClick={() => setMoving(true)}>Move</button>
              <button
                disabled={
                  draft.kind === 'sound'
                    ? !(draft.light || draft.sound) || draft.light === draft.sound
                    : !cameras.some((d) => d.id === draft.camera)
                }
                onClick={() => void save()}
              >
                Save icon
              </button>
            </footer>
          </fieldset>
        </Dialog>
      )}
      {!placing && current && (
        <Dialog
          title={current.label}
          className={'smart-picker ' + (current.kind === 'sound' ? 'sound-panel' : 'camera-panel')}
          onClose={close}
        >
          {current.kind === 'sound' ? (
            <>
              {control(current.light, 'Light')}
              {control(current.sound, 'Sound')}
              {audio && volume && (
                <Volume
                  key={volume.id}
                  markerKey={selected}
                  source={volume}
                  refresh={refresh}
                  disabled={
                    !canControl(soundControl(audio), admin, settings) ||
                    (!admin && bindings['admin:' + volume.id] === '1') ||
                    Object.hasOwn(pending, audio.id)
                  }
                />
              )}
              {commandError && <p role="alert">{commandError}</p>}
            </>
          ) : (
            <Feed key={selected} nanit={current.kind === 'nanit'} id={selected} title={current.label} />
          )}
        </Dialog>
      )}
    </>
  );
}
