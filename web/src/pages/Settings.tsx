import type { ReactNode } from 'react';
import { Navigate, useLocation, useParams } from 'react-router-dom';
import { SourceManager } from '../components/calendar/SourceManager';
import { AccountTab } from '../components/settings/AccountTab';
import { AppearanceTab } from '../components/settings/AppearanceTab';
import { CashTab } from '../components/settings/CashTab';
import { DataTab } from '../components/settings/DataTab';
import { FriendsAndFamilyTab } from '../components/settings/FriendsAndFamilyTab';
import { HouseholdTab } from '../components/settings/HouseholdTab';
import { IntegrationsTab } from '../components/settings/IntegrationsTab';
import { KiosksTab } from '../components/settings/KiosksTab';
import { PeopleTab } from '../components/settings/PeopleTab';
import { TabLinks } from '../components/ui/TabLinks';
import { useAuth } from '../contexts/AuthContext';

const TABS: { id: string; label: string; permission: string; page: ReactNode }[] = [
  { id: 'family', label: 'Family', permission: 'settings.edit', page: <HouseholdTab /> },
  { id: 'cash', label: 'Cash', permission: 'settings.edit', page: <CashTab /> },
  { id: 'friends-family', label: 'Friends and family', permission: 'family.manage', page: <FriendsAndFamilyTab /> },
  { id: 'kiosks', label: 'Kiosks', permission: 'family.manage', page: <KiosksTab /> },
  { id: 'calendars', label: 'Calendars', permission: 'settings.view', page: <SourceManager /> },
  { id: 'people', label: 'People', permission: 'settings.view', page: <PeopleTab /> },
  { id: 'integrations', label: 'Integrations', permission: 'settings.edit', page: <IntegrationsTab /> },
  { id: 'appearance', label: 'Appearance', permission: 'settings.view', page: <AppearanceTab /> },
  { id: 'account', label: 'Account', permission: 'settings.view', page: <AccountTab /> },
  { id: 'data', label: 'Your data', permission: 'settings.view', page: <DataTab /> },
];

/** Where the sections from before each had an address, for bookmarks. */
const OLD_SECTIONS: Record<string, string> = { family: 'people', display: 'family', invites: 'people' };

export function Settings() {
  const { tab } = useParams();
  const { search } = useLocation();
  const { user, hasPermission } = useAuth();
  const tabs = TABS.filter(({ permission }) => hasPermission(permission));
  const active = tabs.find(({ id }) => id === tab);

  if (!active) {
    const params = new URLSearchParams(search);
    const old = params.get('section') ?? '';
    const service = params.get('service');
    if (old === 'sso' && user?.role === 'admin') return <Navigate to="/admin/sign-in" replace />;
    const wanted = OLD_SECTIONS[old] ?? old;
    return <Navigate to={`/settings/${tabs.find(({ id }) => id === wanted)?.id ?? tabs[0].id}${service ? `?service=${encodeURIComponent(service)}` : ''}`} replace />;
  }
  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <h1 className="pt-2 text-2xl font-bold text-ink">Settings</h1>
      <div className="hz-sections">
        <TabLinks label="Settings sections" tabs={tabs} active={active.id} href={(id) => `/settings/${id}`} />
        <div key={active.id} className="min-w-0 space-y-4">{active.page}</div>
      </div>
    </div>
  );
}
