import type { ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AIProviderSettings } from './AIProviderSettings';
import { ImmichSourcesSettings } from './ImmichSourcesSettings';
import { ReportedPhotos } from './ReportedPhotos';
import { FamilySection, FrigateSection, GatusSection, MqttSection, ScreensaverSection, SeerrSection, VikunjaSection, WeatherSection } from './integrations/sections';
import { MusicSettings } from './MusicSettings';

const SECTIONS: { id: string; label: string; content: ReactNode }[] = [
  { id: 'family', label: 'Family', content: <FamilySection /> },
  { id: 'weather', label: 'Weather', content: <WeatherSection /> },
  { id: 'frigate', label: 'Frigate', content: <FrigateSection /> },
  { id: 'mqtt', label: 'MQTT', content: <MqttSection /> },
  { id: 'music', label: 'Music', content: <Titled title="Music Assistant"><MusicSettings /></Titled> },
  { id: 'immich', label: 'Photos', content: <div className="space-y-6"><Titled title="Immich albums"><ImmichSourcesSettings /></Titled><ScreensaverSection /><Titled title="Reported photos"><ReportedPhotos /></Titled></div> },
  { id: 'vikunja', label: 'Vikunja', content: <VikunjaSection /> },
  { id: 'gatus', label: 'Gatus', content: <GatusSection /> },
  { id: 'overseerr', label: 'Overseerr', content: <SeerrSection /> },
  { id: 'ai', label: 'AI', content: <Titled title="AI providers"><AIProviderSettings /></Titled> },
];

function Titled({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-3"><h3 className="text-lg font-semibold">{title}</h3>{children}</section>;
}

export function IntegrationsTab() {
  const [params, setParams] = useSearchParams();
  const active = SECTIONS.find((section) => section.id === params.get('service')) ?? SECTIONS[0];
  return (
    <div className="hz-card">
      <h2 className="mb-3 font-semibold">Integrations</h2>
      <div className="grid min-w-0 gap-5 md:grid-cols-[11rem_minmax(0,1fr)]">
        <nav aria-label="Integrations" className="flex flex-wrap gap-2 md:flex-col">
          {SECTIONS.map(({ id, label }) => (
            <button key={id} type="button" className="hz-button md:justify-start" aria-pressed={active.id === id} onClick={() => setParams({ section: 'integrations', service: id }, { replace: true })}>{label}</button>
          ))}
        </nav>
        <div key={active.id} className="min-w-0">{active.content}</div>
      </div>
    </div>
  );
}
