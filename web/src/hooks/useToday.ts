import { getDateKey, useTimezone } from '../lib/timezone';
import { useNow } from './useNow';

/** The household's date. It changes at midnight, also on a screen nobody touches. */
export function useToday() {
  return getDateKey(useNow(60_000), useTimezone());
}
