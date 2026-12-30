import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { useQuery } from '../../lib/query';
import type { Settings } from './model';

export function useSmartAccess(watch = false) {
  const { user, hasPermission } = useAuth();
  const admin = user?.role === 'admin' && user.sessionType === 'user';
  // Everyone else also depends on what an admin allows, which can change.
  const guest = !admin && Boolean(user) && hasPermission('smart.view');
  const access = useQuery<{ mode: Settings['mode']; revision: string }>(
    guest ? '/api/smart/access' : null,
    () => api.get('/api/smart/access'),
    { refetchInterval: watch ? 15000 : 0 },
  );
  return {
    admin,
    loading: guest && access.loading,
    revision: access.data?.revision,
    allowed: admin || (guest && !!access.data && !access.error && access.data.mode !== 'admin'),
  };
}
