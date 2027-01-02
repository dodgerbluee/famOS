import { Navigate } from 'react-router-dom';
import { GatusWidget } from '../components/integrations/GatusWidget';
import { SeerrWidget } from '../components/integrations/SeerrWidget';
import { useAuth } from '../contexts/AuthContext';

export function Homelab() {
  const { hasPermission } = useAuth();
  if (!hasPermission('dashboard.view')) return <Navigate to="/" replace />;

  return (
    <div className="space-y-3 px-[var(--page-gutter)] py-3">
      <h1 className="text-2xl font-bold">Homelab</h1>
      <div className="lab-page"><GatusWidget /><SeerrWidget /></div>
    </div>
  );
}
