let ahead = 0;

/**
 * Remembers how far this device's clock is ahead of the server's, from the time
 * on an answer. Smaller differences are only the time that the answer took.
 */
export function noteServerTime(date: string | null, now = Date.now()) {
  const server = Date.parse(date ?? '');
  if (Number.isNaN(server)) return;
  const difference = now - server;
  ahead = Math.abs(difference) < 3_000 ? 0 : difference;
}

/** A moment on the server's clock, in the time that this device's clock will show then. */
export function onThisClock(moment: string) {
  return ahead === 0 ? moment : new Date(Date.parse(moment) + ahead).toISOString();
}
