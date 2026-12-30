export interface Repeat {
  /** A choice from REPEATS, '' for never, or 'custom' for a rule Horizon did not make. */
  repeat: string;
  /** The last day it may happen on, or ''. */
  until: string;
  /** The days of the week, such as MO, for an event that repeats by the week. None means the day it is on. */
  days: string[];
}

export const NEVER: Repeat = { repeat: '', until: '', days: [] };
export const WEEK_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const weekday = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
export const repeatsByWeek = (repeat: string) => repeat === 'weekly' || repeat === 'biweekly';

/** The days that are chosen, or the one that the event is on. */
export function repeatDays(value: Repeat, firstDay: string) {
  return value.days.length || !firstDay ? value.days : [WEEK_DAYS[weekday(firstDay)]];
}

/** What the server is told, such as "weekly:MO,WE". */
export function repeatPayload(value: Repeat, firstDay: string) {
  const days = repeatDays(value, firstDay);
  const ownDay = days.length === 1 && days[0] === WEEK_DAYS[weekday(firstDay)];
  return repeatsByWeek(value.repeat) && !ownDay ? `${value.repeat}:${WEEK_DAYS.filter((day) => days.includes(day)).join()}` : value.repeat;
}

/** "Every month on the second Tuesday", as the server counts it. */
function monthlyWeekday(firstDay: string) {
  const nth = ['first', 'second', 'third', 'fourth', 'last'][Math.floor((Number(firstDay.slice(8)) - 1) / 7)];
  return `Every month on the ${nth} ${DAY_NAMES[weekday(firstDay)]}`;
}

export function repeatLabel(repeat: string, firstDay: string, days: string[] = []) {
  if (repeat === 'monthly-weekday' && firstDay) return monthlyWeekday(firstDay);
  const label = REPEATS.find(([value]) => value === repeat)?.[1] ?? 'Repeats';
  return repeatsByWeek(repeat) && days.length > 0 ? `${label} on ${days.map((day) => DAY_NAMES[WEEK_DAYS.indexOf(day)].slice(0, 3)).join(', ')}` : label;
}

export const REPEATS = [
  ['', 'Never'],
  ['daily', 'Every day'],
  ['weekdays', 'Monday to Friday'],
  ['weekly', 'Every week'],
  ['biweekly', 'Every 2 weeks'],
  ['monthly', 'Every month'],
  ['monthly-weekday', 'Every month on the same weekday'],
  ['yearly', 'Every year'],
] as const;

const DAILY: Record<string, string> = { DAILY: 'daily', WEEKLY: 'weekly', MONTHLY: 'monthly', YEARLY: 'yearly' };

/** Reads a calendar rule back into the choices of the event form. */
export function readRepeat(rule: string | undefined, timezone: string): Repeat {
  if (!rule) return NEVER;
  const parts = new Map(rule.split(';').map((part) => part.split('=') as [string, string]));
  const end = parts.get('UNTIL') ?? '';
  let until = end && `${end.slice(0, 4)}-${end.slice(4, 6)}-${end.slice(6, 8)}`;
  if (end.length > 8) {
    const at = new Date(`${until}T${end.slice(9, 11)}:${end.slice(11, 13)}:${end.slice(13, 15)}Z`);
    until = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
  }
  parts.delete('UNTIL');
  const every = DAILY[parts.get('FREQ') ?? ''];
  parts.delete('FREQ');
  // These only say what the server does with the 29th to the 31st.
  if (parts.get('BYSETPOS') === '-1' || parts.get('BYMONTHDAY') === '-1') ['BYSETPOS', 'BYMONTHDAY', 'BYMONTH'].forEach((key) => parts.delete(key));
  if (!every || parts.has('COUNT')) return { repeat: 'custom', until, days: [] };
  if (parts.size === 0) return { repeat: every, until, days: [] };
  const byDay = parts.get('BYDAY') ?? '';
  parts.delete('BYDAY');
  if (every === 'monthly' && parts.size === 0 && /^(-1|[1-4])[A-Z]{2}$/.test(byDay)) return { repeat: 'monthly-weekday', until, days: [] };
  if (every === 'weekly') {
    const days = byDay ? byDay.split(',') : [];
    const everyOther = parts.get('INTERVAL') === '2';
    if (everyOther) parts.delete('INTERVAL');
    if (parts.size === 0 && days.every((day) => WEEK_DAYS.includes(day))) {
      if (!everyOther && byDay === 'MO,TU,WE,TH,FR') return { repeat: 'weekdays', until, days: [] };
      return { repeat: everyOther ? 'biweekly' : 'weekly', until, days };
    }
  }
  return { repeat: 'custom', until, days: [] };
}
