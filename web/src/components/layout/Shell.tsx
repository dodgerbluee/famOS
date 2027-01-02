import { useServiceConnected } from '../../hooks/useServiceConnected';
import { useSettings } from '../../hooks/useSettingsDraft';
import { PageBoundary } from './PageBoundary';
import { Suspense, useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { AccountMenu } from './AccountMenu';
import { HouseBackdrop } from './HouseBackdrop';
import { NavBar } from './NavBar';
import { KeepAlivePages, RouteFallback } from './KeepAlivePages';
import { useAuth } from '../../contexts/AuthContext';
import { ShellStateProvider, type ShellContext } from '../../contexts/ShellContext';
import { ConnectionNotice } from './ConnectionNotice';
import { HomelabSignal } from '../integrations/HomelabSignal';
import { KioskKeyboard } from '../kiosk/KioskKeyboard';

export type { ShellContext };

function isKeepAlivePath(pathname: string) {
  return pathname === '/' || pathname === '/calendar';
}

export function Shell() {
  const connected = useServiceConnected();
  const { user, hasPermission } = useAuth();
  const location = useLocation();
  const [editing, setEditing] = useState(false);
  const [musicSpeakerSlot, setMusicSpeakerSlot] = useState<HTMLDivElement | null>(null);
  const isHome = location.pathname === '/';
  const isMusic = location.pathname === '/music';
  const keepAlive = isKeepAlivePath(location.pathname);
  // The pages that have moved to the look of the house at night.
  const warm = isHome || location.pathname.startsWith('/chores');
  const { data: settings } = useSettings();
  const photo = settings?.home_photo ?? '';

  return (
    <div className={`app-canvas flex h-[100dvh] w-full flex-col ${isHome && photo ? 'dark-scene' : ''}`} data-look={warm ? 'warm' : undefined} data-home={isHome} data-calendar={location.pathname === '/calendar'} data-music={isMusic}>
      <a href="#page" className="hz-skip" onClick={(event) => { event.preventDefault(); document.getElementById('page')?.focus(); }}>Skip to page</a>
      {warm && <HouseBackdrop photo={photo} sky={settings?.home_photo_sky || 'little'} soft={!isHome} />}
      {user && (
        <header className="horizon-topbar safe-top z-50 flex h-[calc(var(--topbar-height)+env(safe-area-inset-top))] shrink-0 items-center justify-between gap-3 px-[var(--page-gutter)]">
            <Link to="/" aria-label="Horizon home" className="horizon-wordmark flex h-11 shrink-0 items-center text-[1.6rem]/none font-bold">
              Horizon
            </Link>

            <div className="flex min-w-0 items-center gap-2">
            <ConnectionNotice />
            {isMusic && <div ref={setMusicSpeakerSlot} className="music-speaker-slot" />}
            <div className="horizon-account min-w-0"><AccountMenu /></div>
            </div>
        </header>
      )}
      <main id="page" tabIndex={-1} className={`${isHome ? '' : 'horizon-page'} min-h-0 min-w-0 flex-1 overscroll-contain ${keepAlive ? 'overflow-hidden' : 'overflow-auto'}`}>
          <ShellStateProvider value={{ editing, setEditing, musicSpeakerSlot }}>
            <KeepAlivePages />
            {!keepAlive && (
              <PageBoundary><Suspense fallback={<RouteFallback />}><Outlet context={{ editing, setEditing } satisfies ShellContext} /></Suspense></PageBoundary>
            )}
          </ShellStateProvider>
      </main>
      <div className="horizon-bottom">
        <NavBar />
        {isHome && user?.role !== 'kid' && hasPermission('dashboard.view') && connected('homelab') && <HomelabSignal />}
      </div>
      <KioskKeyboard />
    </div>
  );
}
