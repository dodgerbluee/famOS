import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { appVersion, GITHUB_REPO } from '../../lib/appVersion';
import { navItems, type NavItem } from './navItems';

const compactPrimary = new Set(['/', '/calendar', '/chores', '/sanders-cash']);
const focusableSelector = 'a[href], button:not([disabled])';

const settingsItem: NavItem = {
  to: '/settings',
  label: 'Settings',
  permission: 'settings.view',
  icon: (active) => (
    <svg className="w-[22px] h-[22px]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={active ? 2.4 : 1.8} strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21h-4v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3v-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3h4v.09A1.7 1.7 0 0 0 15.4 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9c.13.38.34.72.6 1 .3.27.68.4 1.1.4h.09v4h-.09c-.42 0-.8.14-1.1.4-.26.28-.47.62-.6 1Z" />
    </svg>
  ),
};

function routeIsActive(pathname: string, to: string) {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
}

function DockLink({ item }: { item: NavItem }) {
  return (
    <NavLink to={item.to} end={item.to === '/'} className="horizon-dock-link">
      {({ isActive }) => (
        <>
          <span className="horizon-dock-icon">{item.icon(isActive)}</span>
          <span>{item.label}</span>
        </>
      )}
    </NavLink>
  );
}

export function NavBar() {
  const { hasPermission } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const visible = navItems.filter((item) => hasPermission(item.permission));
  const overflow = visible.filter((item) => !compactPrimary.has(item.to));
  const sheetItems = hasPermission(settingsItem.permission) ? [...overflow, settingsItem] : overflow;
  const moreActive = routeIsActive(location.pathname, settingsItem.to) || location.pathname === '/batch'
    ? 'settings'
    : overflow.some((item) => routeIsActive(location.pathname, item.to)) ? 'secondary' : undefined;
  useEffect(() => {
    if (!open) return;
    const dialog = dialogRef.current;
    const trigger = triggerRef.current;
    dialog?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (event.key !== 'Tab' || !dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>(focusableSelector)].filter((item) => item.getClientRects().length > 0);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      trigger?.focus();
    };
  }, [open]);

  return (
    <>
      <nav aria-label="Primary" className="horizon-dock">
        <div className="horizon-dock-links">
          {visible.map((item) => (
            <div key={item.to} className={compactPrimary.has(item.to) ? undefined : 'horizon-dock-secondary'}>
              <DockLink item={item} />
            </div>
          ))}
          <button
            ref={triggerRef}
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            data-current={moreActive}
            onClick={() => setOpen(true)}
            className="horizon-dock-link horizon-dock-more"
          >
            <span className="horizon-dock-icon">
              <svg aria-hidden="true" className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>
            </span>
            <span>More</span>
          </button>
        </div>
      </nav>

      {open && (
        <div className="fixed inset-0 z-[100]">
          <button aria-label="Close navigation" className="absolute inset-0 h-full w-full bg-black/65 animate-overlay-fade-in" onClick={() => setOpen(false)} />
          <div ref={dialogRef} role="dialog" aria-modal="true" aria-label="More destinations" tabIndex={-1} className="horizon-dock-sheet animate-sheet-slide-in">
            <div className="mx-auto mt-2 h-1 w-10 rounded-full bg-border" />
            <div className="flex items-center justify-between px-4 py-2">
              <h2 className="text-sm font-semibold text-ink">More</h2>
              <button onClick={() => setOpen(false)} aria-label="Close destinations" className="flex h-11 w-11 items-center justify-center rounded-control text-ink-muted hover:bg-panel-hover hover:text-ink">×</button>
            </div>
            <div className="grid grid-cols-2 gap-2 px-3 sm:grid-cols-4">
              {sheetItems.map((item) => (
                <NavLink key={item.to} to={item.to} onClick={() => setOpen(false)} className={`flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-control border border-border-subtle bg-panel px-2 text-center text-ink-muted hover:bg-panel-hover aria-[current=page]:border-brand/50 aria-[current=page]:text-brand-soft ${item === settingsItem ? '' : 'horizon-dock-overflow-item'}`}>
                  {({ isActive }) => <><span className={isActive ? 'text-brand-soft' : ''}>{item.icon(isActive)}</span><span className="text-xs font-medium">{item.label}</span></>}
                </NavLink>
              ))}
            </div>
            <div className="flex flex-wrap justify-end gap-x-4 gap-y-2 px-4 pt-4 text-xs text-ink-muted">
              <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer" className="hover:text-brand-soft">GitHub</a>
              <a href={appVersion.url} target="_blank" rel="noopener noreferrer" title={appVersion.description} className="hover:text-brand-soft">Horizon {appVersion.label}</a>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
