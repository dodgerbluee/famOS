import { useEffect, useRef, useState } from 'react';
import { Dialog } from '../ui/Dialog';
import { Choose } from './SmartSettings';
import { canControl, type Area, type Entity, type Settings, type View } from './model';
import { markerFrame, markerKinds, markersIn, soundControl, type Kind, type Marker } from './markers';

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

function Feed({ id, title }: { id: string; title: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState('Connecting…');
  useEffect(() => {
    const img = ref.current!;
    const url = (import.meta.env.VITE_API_URL || '') + '/api/smart/camera?marker=' + encodeURIComponent(id);
    let timer: number,
      stream = true,
      failed = false;
    function clear() {
      window.clearTimeout(timer);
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
      load();
    }
    const renew = window.setInterval(() => {
      if (stream && !failed) start();
    }, 44000);
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clear();
      window.clearInterval(renew);
      document.removeEventListener('visibilitychange', start);
    };
  }, [id, attempt]);
  return (
    <div className="smart-feed">
      <img ref={ref} alt={title} />
      <footer>
        <span role="status">{status}</span>
        <button onClick={() => setAttempt(attempt + 1)}>Reconnect</button>
      </footer>
    </div>
  );
}

interface Props {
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
    });
    setMoving(false);
  }
  function source(field: 'light' | 'sound' | 'camera', title: string, domains: RegExp) {
    if (!draft) return;
    const options = entities.filter((d) => domains.test(d.id));
    return (
      <div className="config-row room-config">
        <span>{title}</span>
        <Choose
          title={'Choose ' + title}
          value={draft[field]}
          choices={[
            { value: '', label: options.length ? 'Unlinked' : 'No matching entities' },
            ...options.map((e) => ({
              value: e.id,
              label: (bindings['label:' + e.id] || e.name) + ' · ' + e.id,
            })),
          ]}
          onChange={(id) => setDraft({ ...draft, [field]: id })}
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
        <span>
          {label}
          <small>{raw?.name || 'Unavailable'}</small>
        </span>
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
                setDraft(m);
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
          onClose={() => {
            if (!busy) close();
          }}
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
                <p>Link a night light and a sound machine separately. A media player uses play and stop.</p>
              </>
            ) : (
              <>
                {source('camera', 'Camera', /^camera\./)}
                <p>
                  Choose the camera entity exposed by Home Assistant. Frigate and Nanit feeds can both appear
                  here.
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
                  onClick={() => {
                    if (window.confirm('Remove this icon?')) void save(true);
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
                    : !draft.camera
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
              {commandError && <p role="alert">{commandError}</p>}
            </>
          ) : (
            <Feed id={selected} title={current.label} />
          )}
        </Dialog>
      )}
    </>
  );
}
