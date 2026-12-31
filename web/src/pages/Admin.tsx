import type { ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { JobsTab } from '../components/admin/JobsTab';
import { LogsTab } from '../components/admin/LogsTab';
import { SignInTab } from '../components/admin/SignInTab';
import { UsersTab } from '../components/admin/UsersTab';
import { TabLinks } from '../components/ui/TabLinks';
import { useAuth } from '../contexts/AuthContext';

const TABS: { id: string; label: string; page: ReactNode }[] = [
  { id: 'users', label: 'Users', page: <UsersTab /> },
  { id: 'sign-in', label: 'Sign-in', page: <SignInTab /> },
  { id: 'logs', label: 'Logs', page: <LogsTab /> },
  { id: 'jobs', label: 'Jobs', page: <JobsTab /> },
];

export function Admin() {
  const { tab } = useParams();
  const { user } = useAuth();
  const active = TABS.find(({ id }) => id === tab);
  if (user?.role !== 'admin') return <Navigate to="/" replace />;
  if (!active) return <Navigate to="/admin/users" replace />;
  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <h1 className="pt-2 text-2xl font-bold text-ink">Admin</h1>
      <div className="hz-sections">
        <TabLinks label="Admin sections" tabs={TABS} active={active.id} href={(id) => `/admin/${id}`} />
        <div key={active.id} className="min-w-0 space-y-4">{active.page}</div>
      </div>
    </div>
  );
}
