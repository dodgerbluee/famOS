import type { CalendarEvent, ChoreTemplate } from '../api/client';
import { eventsOn } from './calendar.ts';
import { formatTime } from './timeFormat.ts';

const count = (value: number, one: string, many = `${one}s`) => `${value} ${value === 1 ? one : many}`;

/** What Home says about today when no AI is connected. */
export function daySummary(events: CalendarEvent[], chores: Pick<ChoreTemplate, 'tasks'>[], today: string, now: Date, timezone: string) {
  const left = eventsOn(events, today, timezone).filter((event) => event.allDay || Date.parse(event.endAt) > now.getTime());
  const next = left.find((event) => !event.allDay && Date.parse(event.startAt) > now.getTime());
  const sentences: string[] = [];
  if (left.length === 0) sentences.push('Nothing more on the calendar today.');
  else if (next) sentences.push(left.length === 1 ? `${next.title} is at ${formatTime(next.startAt, timezone)}.` : `${count(left.length, 'thing')} on the calendar. Next is ${next.title} at ${formatTime(next.startAt, timezone)}.`);
  else sentences.push(`Today: ${left.map((event) => event.title).slice(0, 3).join(', ')}.`);

  const tasks = chores.flatMap((chore) => chore.tasks ?? []);
  const open = tasks.filter((task) => !task.done).length;
  if (tasks.length > 0) sentences.push(open === 0 ? 'Every chore is done!' : `${count(open, 'chore')} to go.`);
  return sentences.join(' ');
}
