import { useEffect, useRef } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { navItems } from './navItems';

export function NavBar() {
  const { hasPermission } = useAuth();
  const { pathname } = useLocation();
  const dock = useRef<HTMLElement>(null);
  const visible = navItems.filter((item) => hasPermission(item.permission));

  useEffect(() => {
    const element = dock.current;
    if (!element) return;
    const revealActiveLink = () => {
      element.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    revealActiveLink();
    const observer = new ResizeObserver(revealActiveLink);
    observer.observe(element);
    return () => observer.disconnect();
  }, [pathname]);

  return (
    <nav ref={dock} aria-label="Primary" className="horizon-dock">
      <div className="horizon-dock-links">
        {visible.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === '/'} className="horizon-dock-link">
            {({ isActive }) => (
              <>
                <span className="horizon-dock-icon">{item.icon(isActive)}</span>
                <span>{item.label}</span>
              </>
            )}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
