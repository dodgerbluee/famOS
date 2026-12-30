import { useState, type FormEvent } from 'react';
import { api, type CalendarEvent, type Countdown } from '../../api/client';
import { getCalendarEventDateKey } from '../../lib/calendar';
import { askConfirm } from '../../lib/confirm';
import { defaultCountdownIcon } from '../../lib/countdowns';
import { formatDate, fromDateKey, useTimezone } from '../../lib/timezone';
import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';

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
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const run = async (work: () => Promise<unknown>, problem: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : problem);
      setBusy(false);
    }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!draft.title.trim() || !draft.eventDate) {
      setError('Fill in what it is and the date.');
      return;
    }
    void run(() => (countdown ? api.put(`/api/countdowns/${countdown.id}`, draft) : api.post('/api/countdowns', draft)), 'Could not save this countdown.');
  };
  const remove = async () => {
    if (!countdown || !(await askConfirm('Delete this countdown?', 'Delete'))) return;
    void run(() => api.delete(`/api/countdowns/${countdown.id}`), 'Could not delete this countdown.');
  };
  const chooseEvent = (id: string) => {
    const event = events.find((item) => item.id === id);
    setDraft(event ? { ...draft, calendarEventId: id, title: event.title, eventDate: getCalendarEventDateKey(event, timezone), icon: '📅' } : { ...draft, calendarEventId: id });
  };

  return (
    <Dialog keepsTyping title={countdown ? 'Edit countdown' : 'New countdown'} onClose={onClose}>
      <form noValidate onSubmit={save} className="space-y-3">
        <label className="hz-field">Category
          <Select value={draft.category} onValueChange={(value) => { const category = value as Countdown['category']; setDraft({ ...draft, category, icon: defaultCountdownIcon(category), calendarEventId: '' }); }} className="w-full px-3">
            {CATEGORIES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </Select>
        </label>
        {draft.category === 'calendar' && (
          <label className="hz-field">Calendar event
            <Select value={draft.calendarEventId} onValueChange={chooseEvent} className="w-full px-3">
              <option value="">Choose an upcoming event…</option>
              {events.map((event) => <option key={event.id} value={event.id}>{event.title} · {formatDate(fromDateKey(getCalendarEventDateKey(event, timezone), timezone), timezone, { month: 'short', day: 'numeric' })}</option>)}
            </Select>
          </label>
        )}
        <label className="hz-field">What are we counting down to?
          <input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className="hz-input" placeholder="Summer vacation" />
        </label>
        <div className="grid grid-cols-[1fr_90px] gap-3">
          <label className="hz-field">Date
            <input type="date" value={draft.eventDate} onChange={(event) => setDraft({ ...draft, eventDate: event.target.value })} className="hz-input" />
          </label>
          <label className="hz-field">Icon
            <input value={draft.icon} onChange={(event) => setDraft({ ...draft, icon: event.target.value })} className="hz-input text-center" />
          </label>
        </div>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-2">
          {countdown && <button type="button" disabled={busy} onClick={() => void remove()} className="min-h-11 px-3 font-semibold text-negative">Delete</button>}
          <button type="button" onClick={onClose} className="hz-button ml-auto">Cancel</button>
          <button type="submit" disabled={busy} className="hz-button hz-button--primary">{busy ? 'Saving…' : countdown ? 'Save' : 'Create countdown'}</button>
        </div>
      </form>
    </Dialog>
  );
}
