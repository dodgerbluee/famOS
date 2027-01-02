import type { ActivityDay } from '../../api/client';
import { dayResult } from '../../lib/streaks';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../../lib/timezone';

/** The last seven days as one row of marks. */
export function WeekStrip({ days, memberId, today }: { days: ActivityDay[]; memberId: string; today: string }) {
  const timezone = useTimezone();
  const byDate = new Map(days.filter((day) => day.memberId === memberId).map((day) => [day.dateKey, day]));
  return (
    <ol className="hz-week" aria-label="Last 7 days">
      {Array.from({ length: 7 }, (_, index) => {
        const date = addDaysInTimezone(fromDateKey(today, timezone), index - 6, timezone);
        const dateKey = getDateKey(date, timezone);
        const day = byDate.get(dateKey);
        const dayState = dayResult(day);
        // Today is not missed until it is over.
        const result = dateKey === today && dayState === 'missed' ? 'open' : dayState;
        const label = `${formatDate(date, timezone, { weekday: 'long' })}: ${day?.total ? `${day.completed} of ${day.total} done` : 'nothing to do'}`;
        return (
          <li key={index} data-result={result} title={label}>
            <span className="sr-only">{label}</span>
            <small aria-hidden="true">{formatDate(date, timezone, { weekday: 'narrow' })}</small>
            <i aria-hidden="true">{result === 'done' ? '✓' : result === 'free' ? '–' : ''}</i>
          </li>
        );
      })}
    </ol>
  );
}
