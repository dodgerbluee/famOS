import { useSmartAccess } from '../smart/useSmartAccess';
import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useServiceConnected } from '../../hooks/useServiceConnected';
import { useAuth } from '../../contexts/AuthContext';
import { Dialog } from '../ui/Dialog';
import { AccountMenu } from './AccountMenu';
import { navItems } from './navItems';

function DockLink({ item, onClick }: { item: typeof navItems[number]; onClick?: () => void }) {
  return (
    <NavLink to={item.to} end={item.to === '/'} onClick={onClick} className="horizon-dock-link">
      {({ isActive }) => (
        <>
          <span className="horizon-dock-icon" aria-hidden="true">{item.icon(isActive)}</span>
          <span>{item.label}</span>
        </>
      )}
    </NavLink>
  );
}

export function NavBar() {
  const { hasPermission, user } = useAuth();
  const { allowed } = useSmartAccess(true);
  const { pathname } = useLocation();
  const dock = useRef<HTMLElement>(null);
  const [pagesOpen, setPagesOpen] = useState(false);
  const connected = useServiceConnected();
  const under = (to: string) => pathname === to || pathname.startsWith(to + '/');
  const visible = navItems.map(item => item.other && hasPermission(item.other.permission) && (under(item.other.to) || !hasPermission(item.permission))
    ? { ...item, ...item.other }
    : item).filter(item => (!item.service || connected(item.service)) && !(item.onHome && hasPermission('dashboard.view'))).filter(item =>
    item.permission === 'smart.view'
      ? allowed
      : hasPermission(item.permission) && !(item.grownUps && user?.role === 'kid')
  );
  const primary = visible.slice(0, 4);
  const morePages = visible.slice(4);
  const activePage = morePages.find(item => under(item.to));

  useEffect(() => {
    const element = dock.current;
    if (!element) return;
    const revealActiveLink = () => {
      if (element.scrollWidth <= element.clientWidth) return;
      const active = element.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active) return;
      const viewport = element.getBoundingClientRect();
      const item = active.getBoundingClientRect();
      if (item.left < viewport.left) element.scrollLeft += item.left - viewport.left;
      else if (item.right > viewport.right) element.scrollLeft += item.right - viewport.right;
    };
    revealActiveLink();
    const observer = new ResizeObserver(revealActiveLink);
    observer.observe(element);
    return () => observer.disconnect();
  }, [pathname]);

  useEffect(() => {
    if (!pagesOpen) return;
    const wideScreen = window.matchMedia('(min-width: 48rem)');
    const closeOnWideScreen = () => { if (wideScreen.matches) setPagesOpen(false); };
    wideScreen.addEventListener('change', closeOnWideScreen);
    return () => wideScreen.removeEventListener('change', closeOnWideScreen);
  }, [pagesOpen]);

  return (
    <>
      <nav ref={dock} aria-label="Primary" className="horizon-dock horizon-dock-desktop">
        <div className="horizon-dock-links">
          {visible.map(item => <DockLink key={item.label} item={item} />)}
          <AccountMenu />
        </div>
      </nav>
      <nav aria-label="Primary" className="horizon-dock horizon-dock-mobile">
        {primary.map(item => <DockLink key={item.label} item={item} />)}
        {morePages.length > 0 && (
          <button
            type="button"
            className="horizon-dock-link"
            aria-haspopup="dialog"
            aria-expanded={pagesOpen}
            aria-label={activePage ? `Pages, current page ${activePage.label}` : 'Pages'}
            data-current={Boolean(activePage)}
            onClick={() => setPagesOpen(true)}
          >
            <span className="horizon-dock-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
                <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z" />
              </svg>
            </span>
            <span>Pages</span>
          </button>
        )}
        <AccountMenu />
      </nav>
      {pagesOpen && (
        <Dialog title="Pages" onClose={() => setPagesOpen(false)} className="horizon-mobile-pages">
          <nav aria-label="All pages" className="grid grid-cols-3 gap-2">
            {visible.map(item => <DockLink key={item.label} item={item} onClick={() => setPagesOpen(false)} />)}
          </nav>
        </Dialog>
      )}
    </>
  );
}
