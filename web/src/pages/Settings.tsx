import { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { FriendsAndFamilyTab } from '../components/settings/FriendsAndFamilyTab';
import { FamilyTab } from '../components/settings/FamilyTab';
import { SourceManager } from '../components/calendar/SourceManager';
import { IntegrationsTab } from '../components/settings/IntegrationsTab';
import { InvitesTab } from '../components/settings/InvitesTab';
import { KiosksTab } from '../components/settings/KiosksTab';
import { SsoTab } from '../components/settings/SsoTab';
import { Select } from '../components/ui/Select';

type Tab = 'family' | 'friends-family' | 'kiosks' | 'calendars' | 'integrations' | 'invites' | 'sso';

export function Settings() {
  const { hasPermission } = useAuth();

  const tabs: { id: Tab; label: string; permission: string }[] = [
    { id: 'family', label: 'Family', permission: 'settings.view' },
    { id: 'friends-family', label: 'Friends and Family', permission: 'family.manage' },
    { id: 'kiosks', label: 'Kiosks', permission: 'family.manage' },
    { id: 'sso', label: 'SSO', permission: 'settings.edit' },
    { id: 'invites', label: 'Invites', permission: 'invites.manage' },
    { id: 'calendars', label: 'Calendars', permission: 'settings.view' },
    { id: 'integrations', label: 'Integrations', permission: 'settings.edit' },
  ];

  const visible = tabs.filter((t) => hasPermission(t.permission));
  const [activeTab, setActiveTab] = useState<Tab>(visible[0]?.id ?? 'family');

  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <header className="horizon-page-header flex items-center justify-between pt-2">
        <h1 className="text-2xl font-bold text-text-bright">Settings</h1>
      </header>

      <div className="grid gap-4 min-[1100px]:grid-cols-[220px_minmax(0,1fr)]">
        <Select aria-label="Settings section" value={activeTab} onChange={event => setActiveTab(event.target.value as Tab)} className="w-full px-3 md:hidden">
          {visible.map(tab => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
        </Select>
        <div className="scrollbar-hide -mx-4 hidden gap-1.5 overflow-x-auto px-4 pb-1 md:flex min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:mx-0 min-[1100px]:h-fit min-[1100px]:flex-col min-[1100px]:overflow-visible min-[1100px]:p-0">
          {visible.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[44px] whitespace-nowrap rounded-control px-4 py-2 text-left text-sm font-medium transition-colors ${
                activeTab === tab.id
                  ? 'bg-brand/15 text-brand-soft ring-1 ring-brand/25'
                  : 'bg-panel text-ink-muted hover:bg-panel-hover hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="min-w-0">
          {activeTab === 'family' && <FamilyTab />}
          {activeTab === 'friends-family' && <FriendsAndFamilyTab />}
          {activeTab === 'kiosks' && <KiosksTab />}
          {activeTab === 'sso' && <SsoTab />}
          {activeTab === 'invites' && <InvitesTab />}
          {activeTab === 'calendars' && <SourceManager />}
          {activeTab === 'integrations' && <IntegrationsTab />}
        </div>
      </div>
    </div>
  );
}
