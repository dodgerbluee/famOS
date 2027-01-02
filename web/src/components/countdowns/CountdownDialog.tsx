import { useState } from 'react';
import { api, type CalendarEvent, type Countdown } from '../../api/client';
import { getCalendarEventDateKey } from '../../lib/calendar';
import { defaultCountdownIcon } from '../../lib/countdowns';
import { formatDate, fromDateKey, useTimezone } from '../../lib/timezone';
import { FormDialog } from '../ui/FormDialog';
import { Select } from '../ui/Select';
import { CountdownCalendars } from './CountdownCalendars';

const CATEGORIES = [
  ['event', 'Event'], ['calendar', 'From calendar'], ['birthday', 'Birthday'], ['anniversary', 'Anniversary'], ['custom', 'Custom'],
] as const;

export function CountdownDialog({ countdown, events, onClose, onSaved }: {
  /** The one to change, or nothing for a new one. */
  countdown?: Countdown;
  events: CalendarEvent[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const timezone = useTimezone();
  const [draft, setDraft] = useState(() => ({
    title: countdown?.title ?? '',
    eventDate: countdown?.eventDate ?? '',
    category: countdown?.category ?? 'event' as Countdown['category'],
    icon: countdown?.icon ?? '✨',
    calendarEventId: countdown?.calendarEventId ?? '',
  }));

  const save = async () => {
    await (countdown ? api.put(`/api/countdowns/${countdown.id}`, draft) : api.post('/api/countdowns', draft));
    onSaved();
  };
  const chooseEvent = (id: string) => {
    const event = events.find((item) => item.id === id);
    setDraft(event ? { ...draft, calendarEventId: id, title: event.title, eventDate: getCalendarEventDateKey(event, timezone), icon: '📅' } : { ...draft, calendarEventId: id });
  };

  return (
    <FormDialog
      title={countdown ? `Edit ${countdown.title}` : 'Add a countdown'}
      action={countdown ? 'Save' : 'Add countdown'}
      canSave={Boolean(draft.title.trim() && draft.eventDate)}
      save={save}
      remove={countdown && { action: 'Delete', title: `Delete ${countdown.title}?`, message: 'It goes away for everyone. It cannot be undone.', run: async () => { await api.delete(`/api/countdowns/${countdown.id}`); onSaved(); } }}
      onClose={onClose}
    >
        {countdown?.calendars && <CountdownCalendars countdown={countdown} />}
        <div className="hz-field"><span>Category</span>
          <Select aria-label="Category" value={draft.category} onValueChange={(value) => { const category = value as Countdown['category']; setDraft({ ...draft, category, icon: defaultCountdownIcon(category), calendarEventId: '' }); }} className="hz-input">
            {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </div>
        {draft.category === 'calendar' && (
          <div className="hz-field"><span>Calendar event</span>
            <Select aria-label="Calendar event" value={draft.calendarEventId} onValueChange={chooseEvent} className="hz-input">
              <option value="">Choose an upcoming event…</option>
              {events.map((event) => <option key={event.id} value={event.id}>{event.title} · {formatDate(fromDateKey(getCalendarEventDateKey(event, timezone), timezone), timezone, { month: 'short', day: 'numeric' })}</option>)}
            </Select>
          </div>
        )}
        <label className="hz-field">What are we counting down to?
          <input required value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className="hz-input" placeholder="Summer vacation" />
        </label>
        <div className="grid grid-cols-[1fr_90px] gap-3">
          <label className="hz-field">Date
            <input type="date" required value={draft.eventDate} onChange={(event) => setDraft({ ...draft, eventDate: event.target.value })} className="hz-input" />
          </label>
          <label className="hz-field">Icon
            <input value={draft.icon} onChange={(event) => setDraft({ ...draft, icon: event.target.value })} className="hz-input text-center" />
          </label>
        </div>
    </FormDialog>
  );
}
