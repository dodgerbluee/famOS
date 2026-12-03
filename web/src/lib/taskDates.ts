import type { VikunjaTaskSimple } from '../api/client';
import { addDaysInTimezone, fromDateKey, getDateKey } from './timezone';

export function taskDateKey(value: string | undefined, timezone: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return getDateKey(value, timezone);
}

export function taskDeadlineWindow(todayKey: string, timezone: string) {
  return getDateKey(addDaysInTimezone(fromDateKey(todayKey, timezone), 7, timezone), timezone);
}

export function isRecurringTaskUpcoming(task: VikunjaTaskSimple, todayKey: string, throughKey: string, timezone: string) {
  const start = taskDateKey(task.startDate, timezone);
  if (start) return start > todayKey;
  const due = taskDateKey(task.dueDate, timezone);
  return due !== null && due > throughKey;
}
