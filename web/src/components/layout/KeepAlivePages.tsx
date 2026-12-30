import { lazyPage } from '../../lib/lazyPage';
import { PageBoundary } from './PageBoundary';
import { Suspense, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { Home } from '../../pages/Home';

const Calendar = lazyPage(() => import('../../pages/Calendar').then((m) => ({ default: m.Calendar })));

// The same element every time, so changing page does not draw a hidden page again.
const home = <PageBoundary><Home /></PageBoundary>;

export function RouteFallback() {
  return (
    <div className="min-h-[40vh] h-full flex items-center justify-center">
      <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

const calendar = <PageBoundary><Suspense fallback={<RouteFallback />}><Calendar /></Suspense></PageBoundary>;

/**
 * Home and Calendar stay mounted across Home↔Calendar (and while visiting other
 * tabs) so the kiosk does not rebuild those trees. Cameras is NOT kept here —
 * live MSE must tear down when leaving /cameras.
 */
export function KeepAlivePages() {
  const location = useLocation();
  const isHome = location.pathname === '/';
  const isCalendar = location.pathname === '/calendar';
  const [seenHome, setSeenHome] = useState(isHome);
  const [seenCalendar, setSeenCalendar] = useState(isCalendar);

  if (isHome && !seenHome) setSeenHome(true);
  if (isCalendar && !seenCalendar) setSeenCalendar(true);

  useEffect(() => {
    import('../../pages/Calendar').catch(() => {});
  }, []);

  return (
    <>
      {seenHome && (
        <div className={isHome ? 'h-full' : 'hidden'} aria-hidden={!isHome}>
          {home}
        </div>
      )}
      {seenCalendar && (
        <div className={isCalendar ? 'h-full' : 'hidden'} aria-hidden={!isCalendar}>
          {calendar}
        </div>
      )}
    </>
  );
}
