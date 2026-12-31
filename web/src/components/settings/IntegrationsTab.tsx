import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useSettings } from '../../hooks/useSettingsDraft';
import { toast, toastError } from '../../lib/toast';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { AIProviderSettings } from './AIProviderSettings';
import { ImmichSourcesSettings } from './ImmichSourcesSettings';
import { KidParticipation } from './KidParticipation';
import { MusicSettings } from './MusicSettings';
import { ReportedPhotos } from './ReportedPhotos';
import { FrigateDialog, GatusDialog, MqttDialog, SeerrDialog, VikunjaDialog, WeatherDialog } from './integrations/sections';
import { TESTS } from './integrations/tests';
import { TestMessage, type TestResult } from './integrations/SettingsDialog';

const SERVICES = [
  { id: 'weather', name: 'Weather', about: 'The forecast for your town', key: 'location_lat', test: TESTS.weather, Form: WeatherDialog },
  { id: 'frigate', name: 'Frigate', about: 'Cameras', key: 'frigate_url', test: TESTS.frigate, Form: FrigateDialog },
  { id: 'mqtt', name: 'MQTT', about: 'Motion alerts from Frigate', key: 'mqtt_host', Form: MqttDialog },
  { id: 'vikunja', name: 'Vikunja', about: 'Chores and tasks. Horizon keeps them itself without it.', key: 'vikunja_url', test: TESTS.vikunja, Form: VikunjaDialog },
  { id: 'gatus', name: 'Gatus', about: 'Which services are up, on Homelab', key: 'gatus_url', test: TESTS.gatus, Form: GatusDialog },
  { id: 'overseerr', name: 'Overseerr or Jellyseerr', about: 'Requested films and shows, on Homelab', key: 'seerr_url', test: TESTS.seerr, Form: SeerrDialog },
];

export function IntegrationsTab() {
  const { user } = useAuth();
  const { data: saved, error, refetch } = useSettings();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(params.get('service'));
  const [testing, setTesting] = useState('');
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const service = SERVICES.find(({ id }) => id === open);

  const run = async (id: string, test: () => Promise<TestResult>) => {
    setTesting(id);
    const result = await test().catch((err: unknown) => ({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' }));
    setResults((current) => ({ ...current, [id]: result }));
    setTesting('');
  };
  const close = () => {
    setOpen(null);
    setResults({});
    if (params.has('service')) setParams({}, { replace: true });
  };
  const writeBriefing = () => api.post('/api/batch/trigger/briefing', {})
    .then(() => toast('Writing the summary. It shows on Home in a moment.', 'success'))
    .catch((err) => toastError(err, 'Could not start the summary.'));

  return (
    <>
      <Section title="Services" intro="Horizon works without any of these.">
        {!saved && (error ? <LoadError what="the services" onRetry={refetch} /> : <LoadingRows label="Loading services" />)}
        <div className="hz-rows">
          {saved && SERVICES.map(({ id, name, about, key, test }) => {
            const on = Boolean(saved[key]);
            const result = results[id];
            return (
              <SettingRow key={id} title={name} badge={<Badge status={result && !result.ok ? 'error' : on ? 'on' : 'off'} />} about={<>{about}<TestMessage result={result ?? null} /></>}>
                {on && test && <button type="button" className="hz-button" aria-label={`Test ${name}`} disabled={testing === id} onClick={() => void run(id, test)}>{testing === id ? 'Testing…' : 'Test'}</button>}
                <button type="button" className="hz-button" aria-label={`${on ? 'Edit' : 'Connect'} ${name}`} onClick={() => setOpen(id)}>{on ? 'Edit' : 'Connect'}</button>
              </SettingRow>
            );
          })}
        </div>
      </Section>
      <Section title="Immich albums" intro="Photos for the screensaver."><ImmichSourcesSettings /></Section>
      <Section title="Reported photos" intro="Someone reported these from the screensaver. A photo that you take out of an album stays in Immich."><ReportedPhotos /></Section>
      <Section title="Music Assistant" intro="Speakers that people can play music on."><MusicSettings /></Section>
      <Section title="AI providers" intro="Write the summary of the day on Home." action={user?.role !== 'admin' && <button type="button" className="hz-button" onClick={() => void writeBriefing()}>Write a summary now</button>}><AIProviderSettings /></Section>
      <KidParticipation feature="choresEnabled" />
      {service && <service.Form onClose={close} />}
    </>
  );
}
