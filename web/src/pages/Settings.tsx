import { useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { FriendsAndFamilyTab } from '../components/settings/FriendsAndFamilyTab';
import { CashTab } from '../components/settings/CashTab';
import { FamilyTab } from '../components/settings/FamilyTab';
import { SourceManager } from '../components/calendar/SourceManager';
import { IntegrationsTab } from '../components/settings/IntegrationsTab';
import { InvitesTab } from '../components/settings/InvitesTab';
import { KiosksTab } from '../components/settings/KiosksTab';
import { SsoTab } from '../components/settings/SsoTab';
import { Select } from '../components/ui/Select';

type Tab = 'family' | 'cash' | 'friends-family' | 'kiosks' | 'calendars' | 'integrations' | 'invites' | 'sso';

export function Settings() {
  const { hasPermission } = useAuth();

  const tabs: { id: Tab; label: string; permission: string }[] = [
    { id: 'family', label: 'Family', permission: 'settings.view' },
    { id: 'cash', label: 'Cash', permission: 'settings.edit' },
    { id: 'friends-family', label: 'Friends & Family', permission: 'family.manage' },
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
        <Select aria-label="Settings section" value={activeTab} onValueChange={(value) => setActiveTab(value as Tab)} className="w-full px-3 md:hidden">
          {visible.map(tab => <option key={tab.id} value={tab.id}>{tab.label}</option>)}
        </Select>
        <nav aria-label="Settings sections" className="scrollbar-hide hidden gap-1.5 overflow-x-auto rounded-card border border-border-subtle bg-panel/70 p-2 md:flex min-[1100px]:sticky min-[1100px]:top-4 min-[1100px]:h-fit min-[1100px]:flex-col">
          {visible.map((tab) => (
            <button
              type="button"
              key={tab.id}
              aria-pressed={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className="min-h-11 shrink-0 whitespace-nowrap rounded-control border border-border-subtle bg-panel-raised px-3 py-2 text-left text-sm font-medium text-ink-muted transition-colors hover:bg-panel-hover hover:text-ink aria-pressed:border-brand/45 aria-pressed:bg-brand/15 aria-pressed:text-brand-soft"
            >
              {tab.label}
            </button>
          ))}
        </nav>

        <div className="min-w-0">
          {activeTab === 'family' && <FamilyTab />}
          {activeTab === 'cash' && <CashTab />}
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
