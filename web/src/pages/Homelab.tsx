import { Navigate } from 'react-router-dom';
import { api, type SeerrStatus } from '../api/client';
import { GatusWidget } from '../components/integrations/GatusWidget';
import { SeerrWidget } from '../components/integrations/SeerrWidget';
import { useAuth } from '../contexts/AuthContext';
import { useQuery } from '../lib/query';

export function Homelab() {
  const { hasPermission } = useAuth();
  const { data: media } = useQuery<SeerrStatus>('/api/seerr/requests', () => api.get('/api/seerr/requests'));
  if (!hasPermission('dashboard.view')) return <Navigate to="/" replace />;

  return (
    <div className="lab-page px-[var(--page-gutter)] py-3">
      <h1 className="text-2xl font-bold">Homelab</h1>
      <GatusWidget first={<SeerrWidget />} firstRows={3 + 3 * (media?.pendingItems?.length ?? 0)} />
    </div>
  );
}
