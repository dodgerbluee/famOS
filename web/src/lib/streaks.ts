import type { ActivityDay } from '../api/client';

export type DayResult = 'done' | 'part' | 'missed' | 'free';

export function dayResult(day: Pick<ActivityDay, 'total' | 'completed'> | undefined): DayResult {
  if (!day || day.total <= 0) return 'free';
  if (day.completed >= day.total) return 'done';
  return day.completed > 0 ? 'part' : 'missed';
}

/**
 * Finished days in a row, ending today or yesterday. Days with nothing to do
 * neither add nor break, and today only counts once it is finished. This matches
 * the count the server shows on the Cash page.
 */
export function streakLength(days: ActivityDay[], memberId: string, today: string) {
  const mine = days
    .filter((day) => day.memberId === memberId && day.total > 0 && day.dateKey <= today)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey));
  let streak = 0;
  for (const day of mine) {
    if (dayResult(day) === 'done') streak++;
    else if (day.dateKey !== today) break;
  }
  return streak;
}
