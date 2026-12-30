import { useEffect, useEffectEvent } from 'react';

const EVENT = 'horizon:wall-rest';
const MINUTE = 60_000;

/** Pages people watch without touching them get longer. */
export function restAfter(pathname: string) {
  return pathname.startsWith('/cameras') || pathname.startsWith('/music') ? 30 * MINUTE : 5 * MINUTE;
}

/** Nobody comes back to something half typed after this long. */
export const ABANDONED = 30 * MINUTE;

export function restWall() {
  window.dispatchEvent(new Event(EVENT));
}

/** Runs when a wall screen was left alone, to go back to today. */
export function useWallRest(reset: () => void) {
  const run = useEffectEvent(reset);
  useEffect(() => {
    const rest = () => run();
    window.addEventListener(EVENT, rest);
    return () => window.removeEventListener(EVENT, rest);
  }, []);
}
