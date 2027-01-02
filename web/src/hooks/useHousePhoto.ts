import { api } from '../api/client';
import { useSmartAccess } from '../components/smart/useSmartAccess';
import { useQuery } from '../lib/query';
import { useSettings } from './useSettingsDraft';

/** The photo behind Home: the one chosen in Settings, or else the outside of the house from Smart. */
export function useHousePhoto() {
  const { data: settings } = useSettings();
  const { allowed } = useSmartAccess();
  const chosen = settings?.home_photo ?? '';
  const { data: smart } = useQuery<{ url: string }>(
    settings && !chosen && allowed ? '/api/smart/house-photo' : null,
    () => api.get('/api/smart/house-photo'),
    { staleTime: 600_000 },
  );
  return { photo: chosen || (settings && smart?.url) || '', fromSmart: !chosen && Boolean(smart?.url), sky: settings?.home_photo_sky || 'little' };
}
