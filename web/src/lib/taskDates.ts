import type { VikunjaTaskSimple } from '../api/client';
import { addDaysInTimezone, fromDateKey, getDateKey } from './timezone';

export function taskDateKey(value: string | undefined, timezone: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return getDateKey(value, timezone);
}

function taskDeadlineWindow(todayKey: string, timezone: string) {
  return getDateKey(addDaysInTimezone(fromDateKey(todayKey, timezone), 7, timezone), timezone);
}

export function isRecurringTaskUpcoming(task: VikunjaTaskSimple, todayKey: string, throughKey: string, timezone: string) {
  const start = taskDateKey(task.startDate, timezone);
  if (start) return start > todayKey;
  const due = taskDateKey(task.dueDate, timezone);
  return due !== null && due > throughKey;
}

export type TaskGroup = 'overdue' | 'today' | 'week' | 'later' | 'anytime' | 'done';

export function taskGroup(task: VikunjaTaskSimple, todayKey: string, timezone: string): TaskGroup {
  if (task.done) return 'done';
  const start = taskDateKey(task.startDate, timezone);
  const due = taskDateKey(task.dueDate, timezone);
  if (start && start > todayKey) return 'later';
  if (!due) return 'anytime';
  if (due < todayKey) return 'overdue';
  if (due === todayKey) return 'today';
  return due <= taskDeadlineWindow(todayKey, timezone) ? 'week' : 'later';
}

/** Soonest first, then most important. */
export function compareTasks(a: VikunjaTaskSimple, b: VikunjaTaskSimple) {
  const when = (task: VikunjaTaskSimple) => Date.parse(task.dueDate || task.startDate || '') || Number.MAX_SAFE_INTEGER;
  return when(a) - when(b) || b.priority - a.priority || a.title.localeCompare(b.title);
}
