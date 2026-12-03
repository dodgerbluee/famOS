import { Navigate } from 'react-router-dom';
import { GatusWidget } from '../components/integrations/GatusWidget';
import { SeerrWidget } from '../components/integrations/SeerrWidget';
import { Page, PageHeader, Surface } from '../components/layout/Page';
import { useAuth } from '../contexts/AuthContext';

export function Homelab() {
  const { hasPermission } = useAuth();
  if (!hasPermission('dashboard.view')) return <Navigate to="/" replace />;

  return (
    <Page>
      <PageHeader className="horizon-page-header"><h1 className="text-2xl font-bold">Homelab Status</h1></PageHeader>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Surface className="p-4 sm:p-5"><GatusWidget initiallyExpanded /></Surface>
        <Surface className="p-4 sm:p-5"><SeerrWidget /></Surface>
      </div>
    </Page>
  );
}
