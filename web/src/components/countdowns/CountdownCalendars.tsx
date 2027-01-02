import type { Countdown } from '../../api/client';

/** Which calendars a countdown is from, or what else put it there. */
export function CountdownCalendars({ countdown }: { countdown: Countdown }) {
  const calendars = countdown.calendars ?? [];
  const source = countdown.id.startsWith('birthday:') ? 'The birthday in Settings › Family'
    : countdown.id.startsWith('holiday:') ? 'The holidays you turned on here'
    : countdown.automatic || calendars.length ? '' : 'Added here by your family';
  return (
    <div>
      <h3 className="text-sm font-semibold text-ink-muted">{calendars.length > 1 ? 'From these calendars' : calendars.length ? 'From this calendar' : 'From'}</h3>
      <ul className="mt-1 grid gap-1 text-ink">
        {calendars.map((calendar) => (
          <li key={calendar.name + calendar.color} className="flex min-h-9 items-center gap-2.5">
            <i aria-hidden="true" className="size-3.5 shrink-0 rounded-full" style={{ background: calendar.color }} />
            <span>{calendar.name}</span>
          </li>
        ))}
        {source && <li className="flex min-h-9 items-center gap-2.5"><i aria-hidden="true" className="size-3.5 shrink-0 rounded-full border border-ink-muted" />{source}</li>}
      </ul>
    </div>
  );
}
