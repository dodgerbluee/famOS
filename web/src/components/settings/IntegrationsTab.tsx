import { useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useSettings } from '../../hooks/useSettingsDraft';
import { toast, toastError } from '../../lib/toast';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { TabLinks } from '../ui/TabLinks';
import { AIProviderSettings } from './AIProviderSettings';
import { ImmichSourcesSettings } from './ImmichSourcesSettings';
import { KidParticipation } from './KidParticipation';
import { MusicSettings } from './MusicSettings';
import { ReportedPhotos } from './ReportedPhotos';
import { FrigateDialog, GatusDialog, MqttDialog, SeerrDialog, VikunjaDialog, WeatherDialog } from './integrations/sections';
import { TESTS } from './integrations/tests';
import { TestMessage, type TestResult } from './integrations/SettingsDialog';

const SERVICES = [
  { id: 'weather', tab: 'Weather', name: 'Weather', about: 'The forecast for your town', key: 'location_lat', test: TESTS.weather, Form: WeatherDialog },
  { id: 'frigate', tab: 'Frigate', name: 'Frigate', about: 'Cameras', key: 'frigate_url', test: TESTS.frigate, Form: FrigateDialog },
  { id: 'mqtt', tab: 'MQTT', name: 'MQTT', about: 'Motion alerts from Frigate', key: 'mqtt_host', Form: MqttDialog },
  { id: 'vikunja', tab: 'Vikunja', name: 'Vikunja', about: 'Chores and tasks.', key: 'vikunja_url', test: TESTS.vikunja, Form: VikunjaDialog },
  { id: 'gatus', tab: 'Gatus', name: 'Gatus', about: 'Which services are up, on Homelab', key: 'gatus_url', test: TESTS.gatus, Form: GatusDialog },
  { id: 'overseerr', tab: 'Overseerr', name: 'Overseerr or Jellyseerr', about: 'Requested films and shows, on Homelab', key: 'seerr_url', test: TESTS.seerr, Form: SeerrDialog },
];

export function IntegrationsTab() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const writeBriefing = () => api.post('/api/batch/trigger/briefing', {})
    .then(() => toast('Writing the summary. It shows on Home in a moment.', 'success'))
    .catch((err) => toastError(err, 'Could not start the summary.'));

  const tabs: { id: string; label: string; page: ReactNode }[] = [
    ...['weather', 'frigate', 'mqtt'].map(serviceTab),
    { id: 'music', label: 'Music', page: <Section title="Music Assistant" intro="Speakers that people can play music on."><MusicSettings /></Section> },
    {
      id: 'immich', label: 'Photos', page: <>
        <Section title="Immich albums" intro="Photos for the screensaver."><ImmichSourcesSettings /></Section>
        <Section title="Reported photos" intro="Someone reported these from the screensaver. A photo that you take out of an album stays in Immich."><ReportedPhotos /></Section>
      </>,
    },
    { ...serviceTab('vikunja'), page: <><Service key="vikunja" id="vikunja" /><KidParticipation feature="choresEnabled" /></> },
    ...['gatus', 'overseerr'].map(serviceTab),
    { id: 'ai', label: 'AI', page: <Section title="AI providers" intro="Write the summary of the day on Home." action={user?.role !== 'admin' && <button type="button" className="hz-button" onClick={() => void writeBriefing()}>Write a summary now</button>}><AIProviderSettings /></Section> },
  ];
  const active = tabs.find(({ id }) => id === params.get('service')) ?? tabs[0];

  return (
    <div className="hz-subsections">
      <TabLinks label="Integrations" tabs={tabs} active={active.id} href={(id) => `/settings/integrations?service=${id}`} />
      <div key={active.id} className="min-w-0 space-y-4">{active.page}</div>
    </div>
  );
}

function serviceTab(id: string) {
  return { id, label: SERVICES.find((service) => service.id === id)!.tab, page: <Service key={id} id={id} /> };
}

function Service({ id }: { id: string }) {
  const { name, about, key, test, Form } = SERVICES.find((service) => service.id === id)!;
  const { data: saved, error, refetch } = useSettings();
  const [open, setOpen] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  const on = Boolean(saved?.[key]);

  const run = async (check: () => Promise<TestResult>) => {
    setTesting(true);
    setResult(await check().catch((err: unknown) => ({ ok: false, msg: err instanceof Error ? err.message : 'It did not answer.' })));
    setTesting(false);
  };
  const close = () => {
    setOpen(false);
    setResult(null);
  };

  return (
    <Section title={name} intro="Horizon works without it.">
      {!saved && (error ? <LoadError what={name} onRetry={refetch} /> : <LoadingRows label={`Loading ${name}`} />)}
      {saved && (
        <SettingRow title="Connection" badge={<Badge status={result && !result.ok ? 'error' : on ? 'on' : 'off'} />} about={<>{about}<TestMessage result={result} /></>}>
          {on && test && <button type="button" className="hz-button" aria-label={`Test ${name}`} disabled={testing} onClick={() => void run(test)}>{testing ? 'Testing…' : 'Test'}</button>}
          <button type="button" className="hz-button" aria-label={`${on ? 'Edit' : 'Connect'} ${name}`} onClick={() => setOpen(true)}>{on ? 'Edit' : 'Connect'}</button>
        </SettingRow>
      )}
      {open && <Form onClose={close} />}
    </Section>
  );
}
