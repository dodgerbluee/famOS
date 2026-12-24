import { lazy, useState, useRef, useEffect } from 'react';
import { christmasDay } from '../christmas/dates';
import { useHouseholdDate } from '../christmas/useHouseholdDate';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { NavBar } from './NavBar';
import { KeepAlivePages } from './KeepAlivePages';
import { useAuth } from '../../contexts/AuthContext';
import { ShellStateProvider, type ShellContext } from '../../contexts/ShellContext';
import { api, type FamilyMember } from '../../api/client';
import { useQuery } from '../../lib/query';
import { appVersion, GITHUB_REPO, reloadLatestApp } from '../../lib/appVersion';
import { HomelabSignal } from '../integrations/HomelabSignal';
import { KioskKeyboard } from '../kiosk/KioskKeyboard';

export type { ShellContext };

const Christmas = lazy(() => import('../christmas/Christmas'));

function isKeepAlivePath(pathname: string) {
  return pathname === '/' || pathname === '/calendar';
}

export function Shell() {
  const { user, logout, hasPermission } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [musicSpeakerSlot, setMusicSpeakerSlot] = useState<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const isHome = location.pathname === '/';
  const today = useHouseholdDate();
  const holiday = christmasDay(today);
  const isMusic = location.pathname === '/music';
  const keepAlive = isKeepAlivePath(location.pathname);
  const { data: family } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'), { enabled: Boolean(user && user.role !== 'kiosk'), staleTime: 60_000 });
  const photo = family?.find((member) => member.id === user?.memberId)?.avatarUrl;

  useEffect(() => {
    if (!menuOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleClick);
    return () => document.removeEventListener('pointerdown', handleClick);
  }, [menuOpen]);

  if (holiday && hasPermission('dashboard.view') && (isHome || location.pathname === '/smart')
      && !new URLSearchParams(location.search).has('classic')) {
    return (
      <ShellStateProvider value={{ editing, setEditing, musicSpeakerSlot }}>
        <Christmas key={today + user?.sessionId} today={today} initial={holiday} />
        <KioskKeyboard />
      </ShellStateProvider>
    );
  }

  return (
    <div className="app-canvas flex h-[100dvh] w-full flex-col" data-home={isHome} data-calendar={location.pathname === '/calendar'} data-music={isMusic}>
      {user && (
        <header className="horizon-topbar safe-top z-50 flex h-[calc(var(--topbar-height)+env(safe-area-inset-top))] shrink-0 items-center justify-between gap-3 px-[var(--page-gutter)]">
            <Link to="/" aria-label="Horizon home" className="horizon-wordmark flex h-11 shrink-0 items-center text-[1.6rem]/none font-bold">
              Horizon
            </Link>

            <div className="flex min-w-0 items-center gap-2">
            {isMusic && <div ref={setMusicSpeakerSlot} className="music-speaker-slot" />}
            <div ref={menuRef} className="relative flex min-w-0 items-center">
              <button
                onClick={() => setMenuOpen(!menuOpen)}
                className="flex min-w-0 items-center gap-2 rounded-control px-2 py-1.5 hover:bg-panel-hover transition-colors"
                aria-label={`Account menu for ${user.name}`}
                aria-expanded={menuOpen}
                aria-haspopup="menu"
              >
                <ProfileAvatar key={photo || user.memberId} name={user.name} photo={photo} />
                <span className="hidden max-w-32 truncate text-sm font-medium text-ink xs:inline sm:max-w-52">{user.name}</span>
                {user.role === 'kiosk' && (
                  <span className="hidden rounded-md bg-panel-hover px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-ink-muted sm:inline">Kiosk</span>
                )}
                <svg
                  className={`h-4 w-4 shrink-0 text-ink-muted transition-transform ${menuOpen ? 'rotate-180' : ''}`}
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
                </svg>
              </button>

              {menuOpen && (
                <div role="menu" className="absolute right-0 top-full z-50 mt-2 max-h-[70dvh] min-w-[11rem] overflow-y-auto rounded-dialog border border-border bg-panel-raised py-1 shadow-2xl">
                  {user.role === 'kiosk' && (
                    <button
                      onClick={reloadLatestApp}
                      className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-ink hover:bg-panel-hover transition-colors"
                    >
                      <svg className="w-4 h-4 text-text-dim" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="23 4 23 10 17 10" />
                        <polyline points="1 20 1 14 7 14" />
                        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                      </svg>
                      Reload
                    </button>
                  )}
                  {hasPermission('settings.view') && (
                    <button
                      onClick={() => { setMenuOpen(false); navigate('/batch'); }}
                      className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-ink hover:bg-panel-hover"
                    >
                      <svg aria-hidden="true" className="size-4 text-text-dim" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M4 5h16v4H4zm0 5h16v4H4zm0 5h16v4H4z" /></svg>
                      Batch
                    </button>
                  )}
                  {hasPermission('settings.view') && (
                    <button
                      onClick={() => { setMenuOpen(false); navigate('/settings'); }}
                      className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-ink hover:bg-panel-hover transition-colors"
                    >
                      <svg className="w-4 h-4 text-text-dim" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
                        <circle cx="12" cy="12" r="3" />
                      </svg>
                      Settings
                    </button>
                  )}
                  {user.role !== 'kiosk' && (
                  <button
                    onClick={() => { setMenuOpen(false); logout(); }}
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm text-negative hover:bg-panel-hover transition-colors"
                  >
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                      <polyline points="16 17 21 12 16 7" />
                      <line x1="21" y1="12" x2="9" y2="12" />
                    </svg>
                    Logout
                  </button>
                  )}
                </div>
              )}
            </div>

            </div>
        </header>
      )}
      <main className={`${isHome ? '' : 'horizon-page'} min-h-0 min-w-0 flex-1 overscroll-contain ${keepAlive ? 'overflow-hidden' : 'overflow-auto'}`}>
          <ShellStateProvider value={{ editing, setEditing, musicSpeakerSlot }}>
            <KeepAlivePages />
            {!keepAlive && (
              <Outlet context={{ editing, setEditing } satisfies ShellContext} />
            )}
          </ShellStateProvider>
      </main>
      <div className="horizon-bottom">
        <NavBar />
        {isHome && hasPermission('dashboard.view') && <HomelabSignal />}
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
      <KioskKeyboard />
    </div>
  );
}

function ProfileAvatar({ name, photo }: { name: string; photo?: string }) {
  const [failed, setFailed] = useState(false);
  const initials = name.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0]).join('').toUpperCase();
  return (
    <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center overflow-hidden rounded-full border border-brand/35 bg-panel-hover text-xs font-bold text-brand-soft">
      {photo && !failed ? <img src={photo} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : initials}
    </span>
  );
}
