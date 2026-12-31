import { Navigate, useLocation, useParams } from 'react-router-dom';
import { SourceManager } from '../components/calendar/SourceManager';
import { AccountTab } from '../components/settings/AccountTab';
import { AppearanceTab } from '../components/settings/AppearanceTab';
import { CashTab } from '../components/settings/CashTab';
import { DataTab } from '../components/settings/DataTab';
import { FriendsAndFamilyTab } from '../components/settings/FriendsAndFamilyTab';
import { HouseholdTab } from '../components/settings/HouseholdTab';
import { KiosksTab } from '../components/settings/KiosksTab';
import { PeopleTab } from '../components/settings/PeopleTab';
import { SectionPage, type SectionTab } from '../components/ui/SectionPage';
import { useAuth } from '../contexts/AuthContext';

const TABS: (SectionTab & { permission: string })[] = [
  { id: 'family', label: 'Family', permission: 'settings.edit', page: <HouseholdTab /> },
  { id: 'cash', label: 'Cash', permission: 'settings.edit', page: <CashTab /> },
  { id: 'friends-family', label: 'Friends and family', permission: 'family.manage', page: <FriendsAndFamilyTab /> },
  { id: 'kiosks', label: 'Kiosks', permission: 'family.manage', page: <KiosksTab /> },
  { id: 'calendars', label: 'Calendars', permission: 'settings.view', page: <SourceManager /> },
  { id: 'people', label: 'People', permission: 'settings.view', page: <PeopleTab /> },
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
    // Integrations used to be a section here.
    if (tab === 'integrations' || old === 'integrations') return <Navigate to={`/integrations${service ? `/${encodeURIComponent(service)}` : ''}`} replace />;
    const wanted = OLD_SECTIONS[old] ?? old;
    return <Navigate to={`/settings/${tabs.find(({ id }) => id === wanted)?.id ?? tabs[0].id}`} replace />;
  }
  return <SectionPage title="Settings" label="Settings sections" tabs={tabs} active={active} base="/settings" />;
}
