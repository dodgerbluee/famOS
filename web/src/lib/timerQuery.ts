import { api, type FamilyTimer } from '../api/client';
import { onThisClock } from './serverClock';

/** A screen whose clock is wrong still counts down to the same moment as the others. */
export async function getTimers() {
  const timers = await api.get<FamilyTimer[]>('/api/timers');
  return timers.map((timer) => ({ ...timer, endsAt: onThisClock(timer.endsAt) }));
}
