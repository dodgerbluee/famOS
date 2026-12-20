import { useEffect, useState } from 'react';
import { api, type WeatherData } from '../../api/client';
import { useQuery } from '../../lib/query';
import { useTimezone } from '../../lib/timezone';
import { isDaylight } from './daylight';

export function useDaylight(enabled: boolean) {
  const timezone = useTimezone();
  const { data } = useQuery<WeatherData>(
    enabled ? '/api/weather' : null,
    () => api.get<WeatherData>('/api/weather'),
    { staleTime: 60_000, refetchInterval: 30 * 60_000 },
  );
  const [day, setDay] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const update = () => setDay(isDaylight(new Date(), timezone, data));
    update();
    const timer = window.setInterval(update, 60_000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [enabled, timezone, data]);
  return enabled && day;
}
