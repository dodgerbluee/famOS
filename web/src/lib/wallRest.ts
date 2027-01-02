import { useEffect, useEffectEvent } from 'react';

const EVENT = 'horizon:wall-rest';
const MINUTE = 60_000;

/** Pages people watch without touching them get longer. */
export function restAfter(pathname: string) {
  return pathname.startsWith('/cameras') || pathname.startsWith('/music') || pathname.startsWith('/flights') ? 30 * MINUTE : 5 * MINUTE;
}

/** Nobody comes back to something half typed after this long. */
export const ABANDONED = 30 * MINUTE;

let resting = false;

export function restWall() {
  resting = true;
  window.dispatchEvent(new Event(EVENT));
  // The page changes right after this, before the forms are gone.
  setTimeout(() => { resting = false; }, 1_000);
}

/** A wall screen is going back to Home by itself, so there is nobody to ask. */
export function isResting() {
  return resting;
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
