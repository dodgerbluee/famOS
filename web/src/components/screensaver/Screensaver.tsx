import { api } from '../../api/client';
import { useQuery } from '../../lib/query';
import { ClockScreensaver } from './ClockScreensaver';
import { PhotoScreensaver } from './PhotoScreensaver';

export function Screensaver() {
  const { data: settings } = useQuery<Record<string, string>>('/api/settings', () => api.get('/api/settings'), { staleTime: 60_000 });
  const timeout = Math.max(0, Number.parseInt(settings?.screensaver_timeout ?? '', 10) || 0);
  return settings?.screensaver_style === 'clock' ? <ClockScreensaver timeout={timeout} /> : <PhotoScreensaver timeout={timeout} />;
}
