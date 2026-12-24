import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { resolveChristmasHome, type ChristmasHomeState } from '../lib/christmas';

export function useChristmasClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

export function useChristmasHome(): ChristmasHomeState & { now: Date; onHome: boolean } {
  const location = useLocation();
  const now = useChristmasClock();
  const resolved = useMemo(() => resolveChristmasHome(now, location.search), [now, location.search]);
  const onHome = location.pathname === '/';
  return { ...resolved, active: onHome && resolved.active, now, onHome };
}

export function useChristmasSeason() {
  const location = useLocation();
  const now = useChristmasClock();
  return useMemo(() => resolveChristmasHome(now, location.search), [now, location.search]);
}
