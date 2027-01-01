import { Navigate, useParams } from 'react-router-dom';
import { api } from '../api/client';
import { AIProviderSettings } from '../components/settings/AIProviderSettings';
import { ImmichSourcesSettings } from '../components/settings/ImmichSourcesSettings';
import { FrigateForm, GatusForm, MqttForm, SeerrForm, VikunjaForm, WeatherForm } from '../components/settings/integrations/sections';
import { HomeAssistantForm } from '../components/settings/integrations/HomeAssistantForm';
import { KidParticipation } from '../components/settings/KidParticipation';
import { MusicSettings } from '../components/settings/MusicSettings';
import { ReportedPhotos } from '../components/settings/ReportedPhotos';
import { SectionPage, type SectionTab } from '../components/ui/SectionPage';
import { Section } from '../components/ui/SettingRow';
import { useAuth } from '../contexts/AuthContext';
import { toast, toastError } from '../lib/toast';

const writeBriefing = () => api.post('/api/batch/trigger/briefing', {})
  .then(() => toast('Writing the summary. It shows on Home in a moment.', 'success'))
  .catch((err) => toastError(err, 'Could not start the summary.'));

/** Other services that Horizon can use. It works without any of them. */
export function Integrations() {
  const { service } = useParams();
  const { user } = useAuth();
  const tabs: SectionTab[] = [
    { id: 'weather', label: 'Weather', page: <WeatherForm /> },
    { id: 'frigate', label: 'Frigate', page: <FrigateForm /> },
    { id: 'mqtt', label: 'MQTT', page: <MqttForm /> },
    ...(user?.role === 'admin' ? [{ id: 'home-assistant', label: 'Home Assistant', page: <HomeAssistantForm /> }] : []),
    { id: 'music', label: 'Music', page: <Section title="Music Assistant" intro="Speakers that people can play music on."><MusicSettings /></Section> },
    {
      id: 'immich', label: 'Photos', page: <>
        <Section title="Immich albums" intro="Photos for the screensaver."><ImmichSourcesSettings /></Section>
        <Section title="Reported photos" intro="Someone reported these from the screensaver. A photo that you take out of an album stays in Immich."><ReportedPhotos /></Section>
      </>,
    },
    { id: 'vikunja', label: 'Vikunja', page: <><VikunjaForm /><KidParticipation feature="choresEnabled" /></> },
    { id: 'gatus', label: 'Gatus', page: <GatusForm /> },
    { id: 'overseerr', label: 'Overseerr', page: <SeerrForm /> },
    // An admin starts it from Admin, Jobs.
    { id: 'ai', label: 'AI', page: <Section title="AI providers" intro="Write the summary of the day on Home." action={user?.role !== 'admin' && <button type="button" className="hz-button" onClick={() => void writeBriefing()}>Write a summary now</button>}><AIProviderSettings /></Section> },
  ];
  const active = tabs.find(({ id }) => id === service);
  if (!active) return <Navigate to={`/integrations/${tabs[0].id}`} replace />;
  return <SectionPage title="Integrations" label="Integrations" tabs={tabs} active={active} base="/integrations" />;
}
