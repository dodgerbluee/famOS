import type { ActivityDay, ChoreTemplate, FamilyMember } from '../../api/client';
import { formatMoney } from '../../lib/money';
import { PersonBoard } from './PersonBoard';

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
  const shown = hideDone ? chores.filter((item) => !item.done) : chores;

  return (
    <PersonBoard
      person={kid}
      label={`${kid.name}'s chores`}
      done={done}
      total={chores.length}
      activity={activity}
      today={today}
      note={chores.length > 0 ? readOnly : undefined}
      entries={shown.length}
      footer={possible > 0 && <p className="chore-board-earned">Earned <span><b>{formatMoney(earned)}</b> of {formatMoney(possible)}</span></p>}
    >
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
    </PersonBoard>
  );
}
