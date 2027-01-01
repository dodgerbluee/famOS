import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { reloadLatestApp } from '../../lib/appVersion';
import { useQuery } from '../../lib/query';
import { chooseTheme, useTheme } from '../../lib/theme';
import { toastError } from '../../lib/toast';
import { VersionLink } from './VersionLink';

const ITEM = 'flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm text-ink hover:bg-panel-hover';

function Icon({ children }: { children: ReactNode }) {
  return <svg aria-hidden="true" className="size-4 shrink-0 text-ink-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">{children}</svg>;
}

export function AccountMenu() {
  const { user, logout, hasPermission } = useAuth();
  const { shown } = useTheme();
  const { pathname } = useLocation();
  const [openAt, setOpenAt] = useState<string | null>(null);
  // Choosing a page closes it.
  const open = openAt === pathname;
  const ref = useRef<HTMLDivElement>(null);
  const isKiosk = user?.role === 'kiosk';
  const { data: family } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'), { enabled: Boolean(user && !isKiosk), staleTime: 60_000 });
  const photo = family?.find((member) => member.id === user?.memberId)?.avatarUrl;

  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpenAt(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpenAt(null);
      ref.current?.querySelector('button')?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  if (!user) return null;
  const close = () => setOpenAt(null);
  // A wall screen has no username.
  const name = user.username || user.name;
  const signOut = () => {
    close();
    logout().catch((error) => toastError(error, 'Could not sign out. Check the connection and try again.'));
  };

  return (
    <div ref={ref} className="relative flex min-w-0 items-center">
      <button type="button" onClick={() => setOpenAt(open ? null : pathname)} aria-expanded={open} className="flex min-h-11 min-w-0 items-center gap-2 rounded-control px-2 py-1.5 transition-colors hover:bg-panel-hover">
        <ProfileAvatar key={photo || user.memberId} name={name} photo={photo} />
        <span className="sr-only">Account menu for {name}</span>
        <span aria-hidden="true" className="hidden max-w-32 truncate text-sm font-medium text-ink xs:inline sm:max-w-52">{name}</span>
        {isKiosk && <span className="hidden rounded-md bg-panel-hover px-1.5 py-0.5 text-2xs text-ink-muted sm:inline">Wall screen</span>}
        <svg aria-hidden="true" className={`h-4 w-4 shrink-0 text-ink-muted transition-transform ${open ? 'rotate-180' : ''}`} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m5 7.5 5 5 5-5" /></svg>
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 max-h-[80dvh] w-60 overflow-y-auto rounded-dialog border border-border bg-panel-raised py-1.5 shadow-2xl">
          {/* The button shows it, except on the narrowest phones. */}
          <div className="border-b border-border-subtle px-4 pb-2.5 pt-1.5 xs:hidden">
            <p className="font-semibold text-ink [overflow-wrap:anywhere]">{name}</p>
          </div>
          <button type="button" className={ITEM} onClick={() => chooseTheme(shown === 'dark' ? 'light' : 'dark')}>
            <Icon>{shown === 'dark' ? <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></> : <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />}</Icon>
            {shown === 'dark' ? 'Light mode' : 'Dark mode'}
          </button>
          {isKiosk && (
            <button type="button" onClick={reloadLatestApp} className={ITEM}>
              <Icon><path d="M20 4v6h-6M4 20v-6h6M5 9a8 8 0 0 1 14-2l1 3M4 14l1 3a8 8 0 0 0 14-2" /></Icon>Reload
            </button>
          )}
          {hasPermission('settings.view') && (
            <Link to="/settings" onClick={close} className={ITEM}>
              <Icon><path d="M4 7h9m5 0h2M4 17h2m5 0h9" /><circle cx="15.5" cy="7" r="2.5" /><circle cx="8.5" cy="17" r="2.5" /></Icon>Settings
            </Link>
          )}
          {hasPermission('settings.edit') && (
            <Link to="/integrations" onClick={close} className={ITEM}>
              <Icon><path d="M9 2v5m6-5v5M6 7h12v4a6 6 0 0 1-12 0V7Zm6 10v5" /></Icon>Integrations
            </Link>
          )}
          {user.role === 'admin' && (
            <Link to="/admin" onClick={close} className={ITEM}>
              <Icon><path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6l-7-3Zm-2.5 9 2 2 3.5-4" /></Icon>Admin
            </Link>
          )}
          <hr className="my-1.5 border-border-subtle" />
          {!isKiosk && (
            <button type="button" onClick={signOut} className={ITEM}>
              <Icon><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4m7 14 5-5-5-5m5 5H9" /></Icon>Sign out
            </button>
          )}
          <VersionLink linked={!isKiosk} />
        </div>
      )}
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
