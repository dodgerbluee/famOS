type DateLike = Date | string | number;

export function formatDate(value: DateLike, timezone: string, options: Intl.DateTimeFormatOptions) {
  const hourRequested = options.hour != null || options.timeStyle != null;
  const hour12 = hourRequested && options.hour12 === undefined && options.hourCycle === undefined;
  return new Intl.DateTimeFormat('en-US', {
    ...(hour12 ? { hour12: true } : {}),
    ...options,
    timeZone: timezone,
  }).format(toDate(value));
}

export function formatTime(value: DateLike, timezone: string, options: Intl.DateTimeFormatOptions = {}) {
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...options,
    timeZone: timezone,
  }).format(toDate(value));
}

function toDate(value: DateLike) {
  return value instanceof Date ? value : new Date(value);
}
