import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useQuery } from '../../lib/query';
import type { Settings } from './model';

export function useSmartAccess(watch = false) {
  const { user } = useAuth();
  const admin = user?.role === 'admin' && user.sessionType === 'user';
  const kiosk = user?.role === 'kiosk' && user.sessionType === 'kiosk';
  const access = useQuery<{ mode: Settings['mode']; revision: string }>(
    kiosk ? '/api/smart/access' : null,
    () => api.get('/api/smart/access'),
    { refetchInterval: watch ? 15000 : 0 },
  );
  return {
    admin,
    loading: kiosk && access.loading,
    revision: access.data?.revision,
    allowed: admin || (kiosk && !!access.data && !access.error && access.data.mode !== 'admin'),
  };
}
