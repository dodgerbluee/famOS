import { Navigate } from 'react-router-dom';
import { GatusWidget } from '../components/integrations/GatusWidget';
import { SeerrWidget } from '../components/integrations/SeerrWidget';
import { Page, PageHeader } from '../components/layout/Page';
import { useAuth } from '../contexts/AuthContext';

export function Homelab() {
  const { hasPermission } = useAuth();
  if (!hasPermission('dashboard.view')) return <Navigate to="/" replace />;

  return (
    <Page>
      <PageHeader className="horizon-page-header"><h1 className="text-2xl font-bold">Homelab Status</h1></PageHeader>
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <GatusWidget />
        <SeerrWidget />
      </div>
    </Page>
  );
}
