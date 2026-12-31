import { useEffect, useState } from 'react';
import { getDateKey, useTimezone } from '../lib/timezone';

/** The time, updated on each whole step. It stops while nobody can see it. */
export function useNow(step: 1_000 | 60_000, active = true) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      setNow(new Date());
      timer = setTimeout(tick, step - (Date.now() % step) + 5);
    };
    timer = setTimeout(tick, 0);
    return () => clearTimeout(timer);
  }, [step, active]);
  return now;
}

/** Today's date in the family's timezone. It moves on by itself at midnight. */
export function useToday() {
  return getDateKey(useNow(60_000), useTimezone());
}
