const formatters = new Map<string, Intl.DateTimeFormat>();

/** Building a formatter takes far longer than using one, and a full calendar asks thousands of times. */
export function formatter(locale: string, timezone: string, options: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${timezone}|${JSON.stringify(options)}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(locale, { ...options, timeZone: timezone });
    formatters.set(key, found);
  }
  return found;
}
