import { Navigate, useParams } from 'react-router-dom';
import { JobsTab } from '../components/admin/JobsTab';
import { LogsTab } from '../components/admin/LogsTab';
import { SignInTab } from '../components/admin/SignInTab';
import { UsersTab } from '../components/admin/UsersTab';
import { SectionPage, type SectionTab } from '../components/ui/SectionPage';
import { useAuth } from '../contexts/AuthContext';

const TABS: SectionTab[] = [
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
  return <SectionPage title="Admin" label="Admin sections" tabs={TABS} active={active} base="/admin" wide={active.id === 'logs'} />;
}
