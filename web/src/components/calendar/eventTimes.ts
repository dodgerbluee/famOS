export interface EventTimes {
  allDay: boolean;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
}

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T12:00Z`) - Date.parse(`${from}T12:00Z`)) / 86_400_000);
}

function addDays(date: string, days: number) {
  const next = new Date(`${date}T12:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** Moves the start and keeps the number of days. */
export function moveStart(times: EventTimes, startDate: string): EventTimes {
  if (!startDate || !times.startDate) return { ...times, startDate };
  return { ...times, startDate, endDate: addDays(startDate, Math.max(0, daysBetween(times.startDate, times.endDate))) };
}

/** Moves the start time and keeps the length, also past midnight. */
export function moveStartTime(times: EventTimes, startTime: string): EventTimes {
  const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
  if (!startTime || !times.startTime || !times.endTime) return { ...times, startTime };
  const length = daysBetween(times.startDate, times.endDate) * 1440 + minutes(times.endTime) - minutes(times.startTime);
  if (!(length > 0)) return { ...times, startTime };
  const end = minutes(startTime) + length;
  const clock = (value: number) => String(value).padStart(2, '0');
  return {
    ...times,
    startTime,
    endDate: addDays(times.startDate, Math.floor(end / 1440)),
    endTime: `${clock(Math.floor((end % 1440) / 60))}:${clock(end % 60)}`,
  };
}

/** A new event: the next whole hour today, or nine in the morning on another day. */
export function newTimes(date: string, now?: string): EventTimes {
  const hour = now ? Math.min(Number(now.slice(0, 2)) + 1, 22) : 9;
  const at = (value: number) => `${String(value).padStart(2, '0')}:00`;
  return { allDay: false, startDate: date, startTime: at(hour), endDate: date, endTime: at(hour + 1) };
}

export function timesProblem({ allDay, startDate, startTime, endDate, endTime }: EventTimes) {
  if (!startDate || !endDate || (!allDay && (!startTime || !endTime))) return 'Enter a valid date and time';
  if (endDate < startDate) return 'The end date must be on or after the start date';
  if (!allDay && startDate === endDate && endTime <= startTime) return 'The end time must be after the start time';
  return '';
}

/** What the server expects, in the household's own time. */
export function timesPayload({ allDay, startDate, startTime, endDate, endTime }: EventTimes) {
  return {
    startAt: allDay ? `${startDate}T00:00` : `${startDate}T${startTime}`,
    endAt: allDay ? `${endDate}T23:59` : `${endDate}T${endTime}`,
    allDay,
  };
}
