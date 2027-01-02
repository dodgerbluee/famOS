import type { ReactNode } from 'react';
import type { ActivityDay, FamilyMember } from '../../api/client';
import { streakLength } from '../../lib/streaks';
import { EventScroller } from '../dashboard/EventScroller';
import { ChoreRing } from './ChoreRing';
import { WeekStrip } from './RecentActivity';

/** One person's day: how far they are, their last week, and a list that scrolls by itself. */
export function PersonBoard({ person, label, done, total, activity, today, note, footer, entries, children }: {
  person: FamilyMember;
  label: string;
  done: number;
  total: number;
  activity: ActivityDay[];
  today: string;
  note?: string;
  footer?: ReactNode;
  /** How many entries the list has, to notice when that changes. */
  entries: number;
  children: ReactNode;
}) {
  const allDone = total > 0 && done === total;
  const streak = streakLength(activity, person.id, today);
  return (
    <section className="chore-board" aria-label={label} data-complete={allDone}>
      <header>
        <ChoreRing name={person.name} color={person.color} photo={person.avatarUrl} done={done} total={total} />
        <div className="min-w-0">
          <h2>{person.name}</h2>
          <p>
            {total === 0 ? 'Nothing to do' : allDone ? 'All done!' : `${done} of ${total} done`}
            {streak >= 2 && <span className="text-ink-muted">, {streak} finished days in a row</span>}
          </p>
        </div>
      </header>
      <WeekStrip days={activity} memberId={person.id} today={today} />
      {note && <p className="text-sm text-ink-muted">{note}</p>}
      <EventScroller className="chore-list" label={`${label}, list`} count={entries}>{children}</EventScroller>
      {footer}
    </section>
  );
}
