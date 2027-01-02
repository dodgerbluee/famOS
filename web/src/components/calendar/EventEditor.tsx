import { useState } from 'react';
import { api, CALENDAR_TIMEOUT, type CalendarEvent } from '../../api/client';
import { getCalendarEventDateKey } from '../../lib/calendar';
import { formatTime, getDateKey, useTimezone } from '../../lib/timezone';
import { EventTimeFields } from './EventTimeFields';
import { timesPayload, timesProblem, type EventTimes } from './eventTimes';
import { FormDialog } from '../ui/FormDialog';
import { RepeatFields } from './RepeatFields';
import { readRepeat, repeatPayload } from './repeats';

function eventTimes(event: CalendarEvent, timezone: string): EventTimes {
  const field = (value: string) => formatTime(value, timezone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const startDate = getCalendarEventDateKey(event, timezone);
  const endDate = event.allDay ? event.endAt.split('T')[0] : getDateKey(event.endAt, timezone);
  return {
    allDay: event.allDay,
    startDate,
    endDate: endDate < startDate ? startDate : endDate,
    startTime: event.allDay ? '09:00' : field(event.startAt),
    endTime: event.allDay ? '10:00' : field(event.endAt),
  };
}

export function EventEditor({ event, onClose, onSaved }: { event: CalendarEvent; onClose: () => void; onSaved: () => void }) {
  const timezone = useTimezone();
  const repeats = Boolean(event.recurrenceRule);
  // Another calendar's series can have exceptions that Horizon would break.
  const canMoveAll = !repeats || event.sourceType === 'local';
  const [title, setTitle] = useState(event.title);
  const [description, setDescription] = useState(event.description ?? '');
  const [location, setLocation] = useState(event.location);
  const original = eventTimes(event, timezone);
  const [times, setTimes] = useState(original);
  const originalRepeat = readRepeat(event.recurrenceRule, timezone);
  const [repeat, setRepeat] = useState(originalRepeat);
  const [onlyThis, setOnlyThis] = useState(true);

  const oneRepeat = repeats && onlyThis;
  const canMove = oneRepeat || canMoveAll;
  const canRepeat = !oneRepeat && event.sourceType === 'local';

  const save = async () => {
    const problem = timesProblem(times);
    if (problem) throw new Error(problem);
    const moved = JSON.stringify(times) !== JSON.stringify(original);
    const repeatsAnew = canRepeat && JSON.stringify(repeat) !== JSON.stringify(originalRepeat);
    // Times go along only when they changed, so renaming a trip keeps all its days.
    await api.put(`/api/calendar/events/${event.id}${oneRepeat ? '?repeats=one' : ''}`, {
      title: title.trim(),
      description: description.trim(),
      location: location.trim(),
      ...(repeatsAnew && { repeat: repeatPayload(repeat, times.startDate), repeatUntil: repeat.repeat && repeat.until }),
      ...((moved || oneRepeat || repeatsAnew) && { ...timesPayload(canMove ? times : original), shownStart: event.startAt }),
    }, CALENDAR_TIMEOUT);
    onSaved();
  };

  return (
    <FormDialog title="Edit event" canSave={Boolean(title.trim())} save={save} onClose={onClose}>
      <label className="hz-field">Title<input type="text" required value={title} onChange={(e) => setTitle(e.target.value)} className="hz-input" /></label>
      {repeats && (
        <div>
          <div role="group" aria-label="What to change" className="flex rounded-control bg-panel-hover p-0.5">
            {[true, false].map((one) => (
              <button key={String(one)} type="button" aria-pressed={onlyThis === one} onClick={() => setOnlyThis(one)} className="min-h-11 flex-1 rounded-lg px-2 text-sm font-semibold text-ink-muted aria-pressed:bg-brand-strong aria-pressed:text-on-brand">
                {one ? 'Only this one' : 'Every one'}
              </button>
            ))}
          </div>
          {!canMove && <p className="mt-2 text-sm text-ink-muted">To move every one or change how often it repeats, use your calendar app.</p>}
        </div>
      )}
      {canMove && <EventTimeFields times={times} onChange={setTimes} />}
      {canRepeat && <RepeatFields firstDay={times.startDate} value={repeat} onChange={setRepeat} custom={originalRepeat.repeat === 'custom'} />}
      {canRepeat && repeats && !repeat.repeat && <p className="text-sm text-ink-muted">Only this one stays. The others disappear, also past ones.</p>}

      <label className="hz-field">Location<input className="hz-input" value={location} onChange={(e) => setLocation(e.target.value)} /></label>
      <label className="hz-field">Description<textarea className="hz-input" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
    </FormDialog>
  );
}
