import type { VikunjaTaskSimple } from '../api/client';

const DAYS: Record<string, number> = { daily: 1, weekly: 7, biweekly: 14 };
const dayNumber = (key: string) => Date.parse(`${key}T00:00:00Z`) / 86_400_000;

/** Whether a task comes round on a later day. */
function fallsOn(task: VikunjaTaskSimple, first: string, day: string) {
  if (first === day) return true;
  if (!task.recurring || first > day) return false;
  const step = DAYS[task.repeat ?? ''];
  if (step) return (dayNumber(day) - dayNumber(first)) % step === 0;
  if (task.repeat !== 'monthly') return false;
  const last = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).getUTCDate();
  return Number(day.slice(8)) === Math.min(Number(first.slice(8)), last);
}

/** Soonest first, then most important. */
function compareTasks(a: VikunjaTaskSimple, b: VikunjaTaskSimple) {
  const when = (task: VikunjaTaskSimple) => Date.parse(task.dueDate || task.startDate || '') || Number.MAX_SAFE_INTEGER;
  return when(a) - when(b) || b.priority - a.priority || a.title.localeCompare(b.title);
}

export interface DayTasks {
  /** What counts for the day: due, still overdue, or finished on it. */
  due: VikunjaTaskSimple[];
  anytime: VikunjaTaskSimple[];
  later: VikunjaTaskSimple[];
  /** Finished before, newest first. */
  finished: VikunjaTaskSimple[];
}

/** One person's tasks on today or a later day. keyOf turns a moment into a day such as 2027-01-15. */
export function tasksOn(tasks: VikunjaTaskSimple[], day: string, today: string, keyOf: (moment?: string) => string | null): DayTasks {
  const result: DayTasks = { due: [], anytime: [], later: [], finished: [] };
  for (const task of [...tasks].sort(compareTasks)) {
    const start = keyOf(task.startDate);
    const due = keyOf(task.dueDate);
    const first = due ?? (task.recurring ? start : null);
    if (day > today) {
      if (first && (!task.done || task.recurring) && fallsOn(task, first, day)) result.due.push({ ...task, done: false });
    } else if (task.done) {
      result[task.doneOn === today || due === today ? 'due' : 'finished'].push(task);
    } else if ((start && start > today) || (first && first > today)) {
      result.later.push(task);
    } else {
      result[first ? 'due' : 'anytime'].push(task);
    }
  }
  result.finished.sort((a, b) => (b.doneOn ?? '').localeCompare(a.doneOn ?? ''));
  return result;
}
