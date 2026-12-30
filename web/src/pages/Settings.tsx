import { appVersion, GITHUB_REPO } from '../lib/appVersion';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { FriendsAndFamilyTab } from '../components/settings/FriendsAndFamilyTab';
import { CashTab } from '../components/settings/CashTab';
import { DisplayTab } from '../components/settings/DisplayTab';
import { FamilyTab } from '../components/settings/FamilyTab';
import { SourceManager } from '../components/calendar/SourceManager';
import { IntegrationsTab } from '../components/settings/IntegrationsTab';
import { InvitesTab } from '../components/settings/InvitesTab';
import { KiosksTab } from '../components/settings/KiosksTab';
import { SsoTab } from '../components/settings/SsoTab';
import { Select } from '../components/ui/Select';

type Tab = 'display' | 'family' | 'cash' | 'friends-family' | 'kiosks' | 'calendars' | 'integrations' | 'invites' | 'sso';

export function Settings() {
  const { user, hasPermission } = useAuth();

  const tabs: { id: Tab; label: string; permission: string }[] = [
    { id: 'family', label: 'Family', permission: 'settings.view' },
    { id: 'display', label: 'Display', permission: 'settings.edit' },
    { id: 'cash', label: 'Cash', permission: 'settings.edit' },
    { id: 'friends-family', label: 'Friends & Family', permission: 'family.manage' },
    { id: 'kiosks', label: 'Kiosks', permission: 'family.manage' },
    { id: 'sso', label: 'SSO', permission: 'settings.edit' },
    { id: 'invites', label: 'Invites', permission: 'invites.manage' },
    { id: 'calendars', label: 'Calendars', permission: 'settings.view' },
    { id: 'integrations', label: 'Integrations', permission: 'settings.edit' },
  ];

  const visible = tabs.filter((t) => hasPermission(t.permission) && (t.id !== 'sso' || user?.role === 'admin'));
  const [params, setParams] = useSearchParams();
  const activeTab = visible.find((tab) => tab.id === params.get('section'))?.id ?? visible[0].id;
  const setActiveTab = (section: Tab) => setParams({ section }, { replace: true });

  return (
    <div className="space-y-4 p-[var(--page-gutter)]">
      <header className="horizon-page-header flex items-center justify-between pt-2">
        <h1 className="text-2xl font-bold text-ink">Settings</h1>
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
          {activeTab === 'display' && <DisplayTab />}
          {activeTab === 'cash' && <CashTab />}
          {activeTab === 'friends-family' && <FriendsAndFamilyTab />}
          {activeTab === 'kiosks' && <KiosksTab />}
          {activeTab === 'sso' && <SsoTab />}
          {activeTab === 'invites' && <InvitesTab />}
          {activeTab === 'calendars' && <SourceManager />}
          {activeTab === 'integrations' && <IntegrationsTab />}
        </div>
      </div>
      <footer className="horizon-version">
        <a href={appVersion.url} target="_blank" rel="noopener noreferrer" title={appVersion.description} className="horizon-build-link">
          <img src="/favicon.svg" width="25" height="25" alt="" />
          <span className="horizon-build-name">Horizon</span>
          <code>{appVersion.label}</code>
        </a>
        <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer" title="Horizon on GitHub" aria-label="Horizon on GitHub" className="horizon-repo-link">
          <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M15 22v-4a3.5 3.5 0 0 0-1-2.7c3.3-.4 6.7-1.6 6.7-7.3a5.7 5.7 0 0 0-1.5-4c.1-.4.7-1.8-.2-3.7 0 0-1.3-.4-4.2 1.5a14.6 14.6 0 0 0-7.6 0C4.3-.1 3 .3 3 .3 2.1 2.2 2.7 3.6 2.8 4a5.7 5.7 0 0 0-1.5 4c0 5.7 3.4 6.9 6.7 7.3A3.5 3.5 0 0 0 7 18v4m0-3c-3 .9-4-1.5-5-2" transform="translate(1 1) scale(.92)" />
          </svg>
        </a>
      </footer>
    </div>
  );
}
