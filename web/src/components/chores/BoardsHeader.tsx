import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../../lib/timezone';

/** The top of the kids' chores and the adults' tasks, which are two sides of one page. */
export function BoardsHeader({ side, actions }: { side: 'kids' | 'adults'; actions: ReactNode }) {
  const { hasPermission } = useAuth();
  return (
    <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <h1 className="text-2xl font-bold">{side === 'kids' ? 'Chores' : 'Tasks'}</h1>
        {hasPermission('chores.view') && hasPermission('tasks.view') && (
          <nav className="hz-segmented" aria-label="Whose list">
            <Link to="/chores" replace aria-current={side === 'kids' ? 'page' : undefined}>Kids</Link>
            <Link to="/tasks" replace aria-current={side === 'adults' ? 'page' : undefined}>Adults</Link>
          </nav>
        )}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </header>
  );
}

export function DayPicker({ day, today, earliest, hideDone, onDay, onHideDone }: {
  day: string;
  today: string;
  /** The first day that can be shown, if there is one. */
  earliest?: string;
  hideDone: boolean;
  onDay: (day: string) => void;
  onHideDone: (hide: boolean) => void;
}) {
  const timezone = useTimezone();
  const date = fromDateKey(day, timezone);
  const move = (days: number) => onDay(getDateKey(addDaysInTimezone(date, days, timezone), timezone));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center gap-1" role="group" aria-label="Choose a day">
        <button type="button" className="hz-button hz-button--square" aria-label="Previous day" disabled={earliest !== undefined && day <= earliest} onClick={() => move(-1)}>‹</button>
        <p aria-live="polite" className="min-w-28 text-center font-semibold text-ink">{day === today ? 'Today' : formatDate(date, timezone, { weekday: 'short', month: 'short', day: 'numeric' })}</p>
        <button type="button" className="hz-button hz-button--square" aria-label="Next day" onClick={() => move(1)}>›</button>
        {day !== today && <button type="button" className="hz-button" onClick={() => onDay(today)}>Back to today</button>}
      </div>
      <button type="button" className="hz-button ms-auto" aria-pressed={hideDone} onClick={() => onHideDone(!hideDone)}>Hide finished</button>
    </div>
  );
}
