import { getDateKey } from './timezone';

export function taskDateKey(value: string | undefined, timezone: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return null;
  return getDateKey(value, timezone);
}
