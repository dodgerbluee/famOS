import { useEffect, useState } from 'react';
import { getDateKey, useTimezone } from '../../lib/timezone';

// Wall screens stay open overnight. Check the household clock again after
// sleep, a timezone change or an adjustment to the system clock.
export function useHouseholdDate() {
  const zone = useTimezone();
  const [today, setToday] = useState(() => getDateKey(new Date(), zone));
  useEffect(() => {
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      setToday(getDateKey(new Date(), zone));
      timer = window.setTimeout(update, 60000 - (Date.now() % 60000));
    };
    update();
    document.addEventListener('visibilitychange', update);
    window.addEventListener('pageshow', update);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
      window.removeEventListener('pageshow', update);
    };
  }, [zone]);
  return today;
}
