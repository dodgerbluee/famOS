import { useState } from 'react';
import { api, type Camera } from '../../../api/client';
import { saveSettings, useSettingsDraft, type SettingsDraft } from '../../../hooks/useSettingsDraft';
import { useQuery } from '../../../lib/query';
import { Select } from '../../ui/Select';
import { IDLE } from '../../../lib/screensaver';
import { SettingField, SettingsDialog } from './SettingsDialog';
import { TESTS } from './tests';

type Props = { onClose: () => void };

/** Clears what a service was connected with. What it brought into Horizon stays. */
const disconnect = (draft: SettingsDraft, name: string, message: string, keys: string[]) => !draft.saved(keys[0]) ? undefined : ({
  action: 'Disconnect', title: `Disconnect ${name}?`, message, run: () => saveSettings(Object.fromEntries(keys.map((key) => [key, '']))),
});

const words = (list: string) => list.split(',').map((word) => word.trim()).filter(Boolean);

function parse<T>(raw: string, fallback: T): T {
  try {
    return raw ? JSON.parse(raw) as T : fallback;
  } catch {
    return fallback;
  }
}

export function FrigateDialog({ onClose }: Props) {
  const draft = useSettingsDraft({ motion_alert_labels: 'person, package' });
  const { data: cameras = [] } = useQuery<Camera[]>('/api/cameras', () => api.get('/api/cameras'));
  const fit = parse<Record<string, string>>(draft.value('camera_fit_modes'), {});
  const alerts = words(draft.value('motion_alert_cameras'));
  const nameOf = (camera: Camera) => camera.name.replaceAll('_', ' ');

  return (
    <SettingsDialog title="Frigate cameras" onClose={onClose} draft={draft} test={TESTS.frigate} disconnect={disconnect(draft, 'Frigate', 'The camera page goes away until you connect it again. Recordings stay in Frigate.', ['frigate_url', 'frigate_username', 'frigate_password', 'frigate_proxy_secret', 'frigate_open_url'])}>
      <SettingField draft={draft} name="frigate_url" label="Address" type="url" placeholder="http://frigate.local:5000" />
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingField draft={draft} name="frigate_username" label="Username, if it asks for one" />
        <SettingField draft={draft} name="frigate_password" label="Password" type="password" autoComplete="new-password" />
        <SettingField draft={draft} name="frigate_proxy_secret" label="Proxy secret, if it asks for one" type="password" autoComplete="new-password" help="The proxy.auth_secret in Frigate's config." />
        <SettingField draft={draft} name="frigate_open_url" label="Address for “Open Frigate”" type="url" placeholder="https://frigate.example.com" help="Only if people open Frigate at another address than Horizon." />
      </div>
      {cameras.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="font-semibold">Picture</legend>
          {cameras.map((camera) => (
            <div key={camera.name} className="flex flex-wrap items-center justify-between gap-2">
              <span className="capitalize">{nameOf(camera)}</span>
              <div className="flex gap-2" role="group" aria-label={`Picture of ${nameOf(camera)}`}>
                {([['cover', 'Fill the tile'], ['contain', 'Show everything']] as const).map(([mode, label]) => (
                  <button key={mode} type="button" className="hz-button" aria-pressed={(fit[camera.name] ?? 'cover') === mode} onClick={() => draft.change('camera_fit_modes', JSON.stringify({ ...fit, [camera.name]: mode }))}>{label}</button>
                ))}
              </div>
            </div>
          ))}
        </fieldset>
      )}
      <SettingField draft={draft} name="motion_alert_labels" label="Show an alert for" placeholder="person, package" help="What Frigate calls it, separated by commas. Alerts need MQTT." />
      {cameras.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="font-semibold">Alerts from</legend>
          <div className="flex flex-wrap gap-2">
            {cameras.map((camera) => {
              const on = alerts.includes(camera.name);
              return <button key={camera.name} type="button" className="hz-button capitalize" aria-pressed={on} onClick={() => draft.change('motion_alert_cameras', (on ? alerts.filter((name) => name !== camera.name) : [...alerts, camera.name]).join(', '))}>{nameOf(camera)}</button>;
            })}
          </div>
          <p className="text-sm text-ink-muted">{alerts.length ? 'Only from these cameras.' : 'None chosen, so every camera can show an alert.'}</p>
        </fieldset>
      )}
    </SettingsDialog>
  );
}

export function MqttDialog({ onClose }: Props) {
  const draft = useSettingsDraft({ mqtt_port: '1883', mqtt_client_id: 'sandershome', mqtt_base_topic: 'frigate', mqtt_discovery_prefix: 'homeassistant' });
  return (
    <SettingsDialog title="MQTT" onClose={onClose} draft={draft} description="Carries motion alerts from Frigate." test={() => api.post('/api/settings/mqtt/test', {
      host: draft.value('mqtt_host'), port: draft.value('mqtt_port'), username: draft.value('mqtt_username'), password: draft.value('mqtt_password'), clientId: draft.value('mqtt_client_id'),
    })} disconnect={disconnect(draft, 'MQTT', 'Motion alerts stop until you connect it again.', ['mqtt_host', 'mqtt_username', 'mqtt_password'])}>
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingField draft={draft} name="mqtt_host" label="Host" placeholder="mqtt.local" />
        <SettingField draft={draft} name="mqtt_port" label="Port" type="number" min={1} max={65535} />
        <SettingField draft={draft} name="mqtt_username" label="Username, if it asks for one" />
        <SettingField draft={draft} name="mqtt_password" label="Password" type="password" autoComplete="new-password" />
        <SettingField draft={draft} name="mqtt_base_topic" label="Frigate's topic" />
        <SettingField draft={draft} name="mqtt_client_id" label="Client ID" />
        <SettingField draft={draft} name="mqtt_discovery_prefix" label="Discovery prefix" />
      </div>
    </SettingsDialog>
  );
}

export function GatusDialog({ onClose }: Props) {
  const draft = useSettingsDraft();
  return (
    <SettingsDialog title="Gatus" onClose={onClose} draft={draft} description="Shows on Homelab which of your services are up." test={TESTS.gatus} disconnect={disconnect(draft, 'Gatus', 'Homelab no longer shows which services are up.', ['gatus_url'])}>
      <SettingField draft={draft} name="gatus_url" label="Address" type="url" placeholder="https://status.example.com" />
    </SettingsDialog>
  );
}

export function SeerrDialog({ onClose }: Props) {
  const draft = useSettingsDraft();
  return (
    <SettingsDialog title="Overseerr or Jellyseerr" onClose={onClose} draft={draft} description="Shows on Homelab which films and shows people asked for." test={TESTS.seerr} disconnect={disconnect(draft, 'Overseerr', 'Homelab no longer shows requests. They stay in Overseerr.', ['seerr_url', 'seerr_api_key'])}>
      <SettingField draft={draft} name="seerr_url" label="Address" type="url" placeholder="https://seerr.example.com" />
      <SettingField draft={draft} name="seerr_api_key" label="API key" type="password" autoComplete="new-password" help="In its own Settings, under General." />
    </SettingsDialog>
  );
}

export function VikunjaDialog({ onClose }: Props) {
  const draft = useSettingsDraft();
  const { data: projects = [] } = useQuery<{ id: number; title: string }[]>('/api/vikunja/projects', () => api.get('/api/vikunja/projects'));
  const excluded = parse<number[]>(draft.value('vikunja_excluded_projects'), []);
  return (
      <SettingsDialog title="Vikunja" onClose={onClose} draft={draft} description="Optional. Horizon keeps chores and tasks itself until you connect Vikunja, then moves the open ones there." test={TESTS.vikunja} disconnect={disconnect(draft, 'Vikunja', 'Horizon stops showing the chores and tasks that are in Vikunja. They stay there.', ['vikunja_url', 'vikunja_api_key'])}>
        <SettingField draft={draft} name="vikunja_url" label="Address" type="url" placeholder="https://vikunja.example.com" />
        <SettingField draft={draft} name="vikunja_api_key" label="API token" type="password" autoComplete="new-password" help="In Vikunja's Settings, under API Tokens." />
        {projects.length > 0 && (
          <fieldset className="space-y-2">
            <legend className="font-semibold">Projects to show</legend>
            <div className="flex flex-wrap gap-2">
              {projects.map(({ id, title }) => {
                const hidden = excluded.includes(id);
                return <button key={id} type="button" className="hz-button" aria-pressed={!hidden} onClick={() => draft.change('vikunja_excluded_projects', JSON.stringify(hidden ? excluded.filter((one) => one !== id) : [...excluded, id]))}>{title}</button>;
              })}
            </div>
          </fieldset>
        )}
      </SettingsDialog>
  );
}

export function ScreensaverDialog({ onClose }: Props) {
  const draft = useSettingsDraft({ screensaver_timeout: '300', screensaver_style: 'photos' });
  const value = draft.value('screensaver_timeout');
  return (
    <SettingsDialog title="Screensaver" onClose={onClose} draft={draft}>
      <div className="hz-field max-w-xs"><span>Show</span>
        <Select aria-label="What the screensaver shows" className="hz-input" value={draft.value('screensaver_style')} onValueChange={(next) => draft.change('screensaver_style', next)}>
          <option value="photos">Photos from Immich</option>
          <option value="clock">A large clock</option>
        </Select>
      </div>
      <div className="hz-field max-w-xs"><span>Start</span>
        <Select aria-label="Start the screensaver" className="hz-input" value={value} onValueChange={(next) => draft.change('screensaver_timeout', next)}>
          {!IDLE.some(([seconds]) => seconds === value) && <option value={value}>After {value} seconds</option>}
          {IDLE.map(([seconds, label]) => <option key={seconds} value={seconds}>{label}</option>)}
        </Select>
      </div>
    </SettingsDialog>
  );
}

interface Place { name: string; lat: number; lon: number }

export function WeatherDialog({ onClose }: Props) {
  const draft = useSettingsDraft();
  const [query, setQuery] = useState('');
  const [places, setPlaces] = useState<Place[] | null>(null);
  const [problem, setProblem] = useState('');
  const [searching, setSearching] = useState(false);

  const search = async () => {
    if (query.trim().length < 2) return;
    setSearching(true);
    setProblem('');
    try {
      setPlaces(await api.get<Place[]>(`/api/weather/places?q=${encodeURIComponent(query.trim())}`));
    } catch (err) {
      setPlaces(null);
      setProblem(err instanceof Error ? err.message : 'Could not search.');
    } finally {
      setSearching(false);
    }
  };
  const chosen = (place: Place) => draft.value('location_lat') === String(place.lat) && draft.value('location_lon') === String(place.lon);

  return (
    <SettingsDialog title="Weather" onClose={onClose} draft={draft} description="Search for your town, or type its coordinates." test={TESTS.weather}>
      <div className="flex items-end gap-2" role="search">
        <label className="hz-field min-w-0 flex-1">Town or postal code
          <input className="hz-input" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void search(); } }} />
        </label>
        <button type="button" className="hz-button" disabled={searching || query.trim().length < 2} onClick={() => void search()}>{searching ? 'Searching…' : 'Search'}</button>
      </div>
      <div role="status">
        {problem && <p className="text-sm text-negative">{problem}</p>}
        {places?.length === 0 && <p className="text-sm text-ink-muted">Nothing found. Try the nearest larger town.</p>}
      </div>
      {!!places?.length && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Places found">
          {places.map((place) => (
            <button key={`${place.lat},${place.lon}`} type="button" className="hz-button" aria-pressed={chosen(place)} onClick={() => { draft.change('location_lat', String(place.lat)); draft.change('location_lon', String(place.lon)); }}>{place.name}</button>
          ))}
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <SettingField draft={draft} name="location_lat" label="Latitude" inputMode="text" placeholder="33.749" />
        <SettingField draft={draft} name="location_lon" label="Longitude" inputMode="text" placeholder="-84.388" />
      </div>
    </SettingsDialog>
  );
}
