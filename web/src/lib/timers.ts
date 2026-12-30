import type { FamilyTimer } from '../api/client';

export function secondsLeft(timer: FamilyTimer, now: number) {
  if (timer.status !== 'running') return timer.remainingSeconds;
  return Math.max(0, Math.ceil((Date.parse(timer.endsAt) - now) / 1_000));
}

export function formatDuration(seconds: number) {
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

/** Timers that ran out just now. Older ones are not announced after a reload. */
export function justFinished(timers: FamilyTimer[], now: number, within: number) {
  return timers.filter((timer) => {
    const over = now - Date.parse(timer.endsAt);
    return timer.status !== 'paused' && over >= 0 && over < within;
  });
}

export function isFinished(timer: FamilyTimer, now: number) {
  return timer.status === 'complete' || (timer.status === 'running' && secondsLeft(timer, now) === 0);
}

/** What Home lists: the next to ring first, then those that rang in the last hour. */
export function shownTimers(timers: FamilyTimer[], now: number) {
  return timers
    .filter((timer) => !isFinished(timer, now) || now - Date.parse(timer.endsAt) < 60 * 60_000)
    .sort((a, b) => Number(isFinished(a, now)) - Number(isFinished(b, now)) || secondsLeft(a, now) - secondsLeft(b, now));
}
