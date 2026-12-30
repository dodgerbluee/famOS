import { useState, type FormEvent } from 'react';
import { api, CALENDAR_TIMEOUT, type CalendarEvent } from '../../api/client';
import { getCalendarEventDateKey } from '../../lib/calendar';
import { formatTime, getDateKey, useTimezone } from '../../lib/timezone';
import { EventTimeFields } from './EventTimeFields';
import { timesPayload, timesProblem, type EventTimes } from './eventTimes';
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

export function EventEditor({ event, onCancel, onSaved }: { event: CalendarEvent; onCancel: () => void; onSaved: () => void }) {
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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const oneRepeat = repeats && onlyThis;
  const canMove = oneRepeat || canMoveAll;
  const canRepeat = !oneRepeat && event.sourceType === 'local';

  const handleSave = async (submit: FormEvent) => {
    submit.preventDefault();
    if (saving) return;
    if (!title.trim()) { setError('Title is required'); return; }
    const problem = timesProblem(times);
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError('');
    try {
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
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to save');
      setSaving(false);
    }
  };

  return (
    <form noValidate onSubmit={handleSave} className="space-y-4">
      <label className="hz-field">Title<input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className="hz-input" /></label>
      {repeats && (
        <div>
          <div role="group" aria-label="What to change" className="flex rounded-control bg-panel-hover p-0.5">
            {[true, false].map((one) => (
              <button key={String(one)} type="button" aria-pressed={onlyThis === one} onClick={() => setOnlyThis(one)} className="min-h-11 flex-1 rounded-lg px-2 text-sm font-semibold text-ink-muted aria-pressed:bg-brand-strong aria-pressed:text-white">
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

      <div>
        <label htmlFor="event-Location" className="block text-sm text-ink-muted mb-1">Location</label>
        <input
          id="event-Location"
          type="text"
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder="Optional"
          className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
        />
      </div>

      <div>
        <label htmlFor="event-Description" className="block text-sm text-ink-muted mb-1">Description</label>
        <textarea
          id="event-Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Optional"
          rows={2}
          className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand resize-none"
        />
      </div>

      {error && <p role="alert" className="text-negative text-sm">{error}</p>}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving}
          className="flex-1 bg-brand-strong text-white font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
        >
          {saving ? 'Saving...' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-3 rounded-xl text-ink-muted font-medium min-h-[48px]"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
