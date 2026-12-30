import { display } from './display.ts';
import { formatter } from './formatter.ts';

type DateLike = Date | string | number;

// Callers that ask for hour12 or hourCycle themselves are filling a form field.
function clockOptions(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormatOptions {
  if (options.hour12 !== undefined || options.hourCycle !== undefined) return {};
  return display().clock === '24' ? { hourCycle: 'h23' } : { hour12: true };
}

export function formatDate(value: DateLike, timezone: string, options: Intl.DateTimeFormatOptions) {
  const hourRequested = options.hour != null || options.timeStyle != null;
  return formatter('en-US', timezone, {
    ...(hourRequested ? clockOptions(options) : {}),
    ...options,
  }).format(toDate(value));
}

export function formatTime(value: DateLike, timezone: string, options: Intl.DateTimeFormatOptions = {}) {
  return formatter('en-US', timezone, {
    hour: 'numeric',
    minute: '2-digit',
    ...clockOptions(options),
    ...options,
  }).format(toDate(value));
}

function toDate(value: DateLike) {
  return value instanceof Date ? value : new Date(value);
}
