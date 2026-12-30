import type { CalendarEvent } from '../api/client';
import { formatDate, formatTime } from './timeFormat.ts';
import { fromDateKey, getDateKey } from './zonedDates.ts';

export type EventVisualState = 'normal' | 'muted' | 'highlight';

/** Over, on right now, or neither. A whole day is not marked: nothing about it is urgent. */
export function getEventVisualState(event: CalendarEvent, now: Date): EventVisualState {
  const current = now.getTime();
  if (new Date(event.endAt).getTime() <= current) return 'muted';
  return !event.allDay && new Date(event.startAt).getTime() <= current ? 'highlight' : 'normal';
}

export function getCalendarEventDateKey(event: CalendarEvent, timezone: string) {
	if (event.allDay) {
		return event.startAt.split('T')[0];
	}
	return getDateKey(event.startAt, timezone);
}

/** The last day an event is on. One that ends at midnight is not on the day that starts then. */
export function lastDayKey(event: CalendarEvent, timezone: string): string {
  if (!event.allDay) {
    const end = getDateKey(new Date(Date.parse(event.endAt) - 1).toISOString(), timezone);
    const start = getDateKey(event.startAt, timezone);
    return end < start ? start : end;
  }
  const [day, time = ''] = event.endAt.split('T');
  if (!time.startsWith('00:00')) return day;
  const before = new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const start = event.startAt.split('T')[0];
  return before < start ? start : before;
}

export function eventSpansDate(event: CalendarEvent, dateKey: string, timezone: string): boolean {
  const startKey = getCalendarEventDateKey(event, timezone);
  if (startKey === dateKey) return true;

  const endKey = lastDayKey(event, timezone);
  if (startKey === endKey) return false;
  if (event.allDay) return dateKey > startKey && dateKey <= endKey;

  const dayStart = fromDateKey(dateKey, timezone, 0).getTime();
  const evStart = new Date(event.startAt).getTime();
  const evEnd = new Date(event.endAt).getTime();
  return evStart < dayStart + 86400000 && evEnd > dayStart;
}

export function isMultiDayEvent(event: CalendarEvent, timezone: string): boolean {
  return getCalendarEventDateKey(event, timezone) !== lastDayKey(event, timezone);
}

/** When an event is on, in one line for its days and one for its hours. The hours are empty when they are in the first line. */
export function describeWhen(event: CalendarEvent, timezone: string, options: Intl.DateTimeFormatOptions): { days: string; hours: string } {
  const day = (key: string) => formatDate(fromDateKey(key, timezone), timezone, options);
  const first = day(getCalendarEventDateKey(event, timezone));
  if (!isMultiDayEvent(event, timezone)) {
    return { days: first, hours: event.allDay ? 'All day' : `${formatTime(event.startAt, timezone)} – ${formatTime(event.endAt, timezone)}` };
  }
  if (event.allDay) return { days: `${first} – ${day(lastDayKey(event, timezone))}`, hours: 'All day' };
  return {
    days: `${first}, ${formatTime(event.startAt, timezone)} – ${day(getDateKey(event.endAt, timezone))}, ${formatTime(event.endAt, timezone)}`,
    hours: '',
  };
}

/** What the bar of an event over several days says in one week. */
export function barLabel(event: CalendarEvent, startsHere: boolean, timezone: string) {
  if (!startsHere) return `↳ ${event.title}`;
  return event.allDay ? event.title : `${formatTime(event.startAt, timezone)} ${event.title}`;
}

/** When an event is on during one day. A party until 1 AM does not start again on the second day. */
export function eventTimeOn(event: CalendarEvent, dateKey: string, timezone: string) {
  if (event.allDay) return 'All day';
  if (getDateKey(event.startAt, timezone) === dateKey) return formatTime(event.startAt, timezone);
  return getDateKey(event.endAt, timezone) === dateKey ? `Until ${formatTime(event.endAt, timezone)}` : 'All day';
}

/** All-day and continuing events first, then by start. */
export function eventsOn(events: CalendarEvent[], dateKey: string, timezone: string) {
  const startsToday = (event: CalendarEvent) => !event.allDay && getDateKey(event.startAt, timezone) === dateKey;
  return events
    .filter((event) => eventSpansDate(event, dateKey, timezone))
    .sort((a, b) => Number(startsToday(a)) - Number(startsToday(b)) || Date.parse(a.startAt) - Date.parse(b.startAt));
}
