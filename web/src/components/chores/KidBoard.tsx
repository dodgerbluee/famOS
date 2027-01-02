import type { ActivityDay, ChoreTemplate, FamilyMember } from '../../api/client';
import { formatMoney } from '../../lib/money';
import { streakLength } from '../../lib/streaks';
import { ChoreRing } from './ChoreRing';
import { WeekStrip } from './RecentActivity';

export interface KidChore {
  chore: ChoreTemplate;
  taskId?: number;
  done: boolean;
  sharedWith: string[];
}

export function KidBoard({ kid, chores, hideDone, activity, today, readOnly, busy, onToggle, onEdit }: {
  kid: FamilyMember;
  chores: KidChore[];
  hideDone: boolean;
  activity: ActivityDay[];
  today: string;
  /** Why this board cannot be changed, or empty when it can. */
  readOnly: string;
  busy: ReadonlySet<number>;
  onToggle: (item: KidChore) => void;
  onEdit?: (chore: ChoreTemplate) => void;
}) {
  const done = chores.filter((item) => item.done).length;
  const allDone = chores.length > 0 && done === chores.length;
  const earned = chores.reduce((sum, item) => sum + (item.done ? item.chore.rewardAmount : 0), 0);
  const possible = chores.reduce((sum, item) => sum + item.chore.rewardAmount, 0);
  const streak = streakLength(activity, kid.id, today);
  const shown = hideDone ? chores.filter((item) => !item.done) : chores;

  return (
    <section className="chore-board" aria-label={`${kid.name}'s chores`} data-complete={allDone}>
      <header>
        <ChoreRing name={kid.name} color={kid.color} photo={kid.avatarUrl} done={done} total={chores.length} />
        <div className="min-w-0">
          <h2>{kid.name}</h2>
          <p>
            {chores.length === 0 ? 'Nothing to do' : allDone ? 'All done!' : `${done} of ${chores.length} done`}
            {streak >= 2 && <span className="text-ink-muted">, {streak} finished days in a row</span>}
          </p>
        </div>
      </header>

      <WeekStrip days={activity} memberId={kid.id} today={today} />

      {readOnly && chores.length > 0 && <p className="text-sm text-ink-faint">{readOnly}</p>}
      <ul>
        {shown.map((item) => {
          const { chore } = item;
          const details = [
            chore.scheduleLabel || (chore.recurrence === 'once' ? 'One-time' : chore.recurrence),
            item.sharedWith.length > 0 && `with ${item.sharedWith.join(', ')}`,
          ].filter(Boolean).join(' · ');
          return (
            <li key={chore.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={item.done}
                className="hz-check"
                disabled={Boolean(readOnly) || !item.taskId || busy.has(item.taskId)}
                onClick={() => onToggle(item)}
              >
                <span aria-hidden="true" className="hz-check-mark">✓</span>
                <span aria-hidden="true" className="hz-check-icon">{chore.icon || '📋'}</span>
                <span className="hz-check-copy">
                  <b>{chore.title}</b>
                  <small>{details}</small>
                </span>
                {chore.rewardAmount > 0 && <span className="hz-check-reward">+{formatMoney(chore.rewardAmount)}</span>}
              </button>
              {onEdit && <button type="button" className="hz-more" aria-label={`Edit ${chore.title}`} onClick={() => onEdit(chore)}>⋯</button>}
            </li>
          );
        })}
      </ul>
      {hideDone && allDone && <p className="text-sm text-ink-muted">Finished chores are hidden.</p>}
      {possible > 0 && <p className="chore-board-earned">Earned <span><b>{formatMoney(earned)}</b> of {formatMoney(possible)}</span></p>}
    </section>
  );
}
