import { tinted } from '../../lib/tinted';
import { useState } from 'react';
import { api, CALENDAR_TIMEOUT, type CalendarEvent } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Dialog } from '../ui/Dialog';
import { colorWithAlpha, formatCalendarLabel } from '../../lib/calendarDisplay';
import { describeWhen, getCalendarEventDateKey } from '../../lib/calendar';
import { EventEditor } from './EventEditor';
import { readRepeat, repeatLabel } from './repeats';
import { useTimezone } from '../../lib/timezone';

interface EventDetailProps {
  event: CalendarEvent;
  onClose: () => void;
  onUpdated?: () => void;
}

export function EventDetail({ event, onClose, onUpdated }: EventDetailProps) {
  const timezone = useTimezone();
  const mayEdit = useAuth().hasPermission('calendar.edit');
  const canEdit = mayEdit && event.editable !== false;
  const repeats = Boolean(event.recurrenceRule);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const rule = readRepeat(event.recurrenceRule, timezone);
  const howOften = repeatLabel(rule.repeat, getCalendarEventDateKey(event, timezone), rule.days);
  const when = describeWhen(event, timezone, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const details = [when.hours, repeats && howOften].filter(Boolean).join(' · ');

  const remove = async (which = '') => {
    await api.delete(`/api/calendar/events/${event.id}${which && `?repeats=${which}`}`, CALENDAR_TIMEOUT);
    onUpdated?.();
    onClose();
  };

  if (editing) {
    return <EventEditor event={event} onClose={() => setEditing(false)} onSaved={() => { onUpdated?.(); onClose(); }} />;
  }
  return (
    <Dialog title={event.title} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-ink-muted">
          <p>{when.days}</p>
          {details && <p>{details}</p>}
        </div>
        {event.location && (
          <div>
            <p className="text-ink-muted text-sm">Location</p>
            <p className="text-ink">{event.location}</p>
          </div>
        )}

        {event.description && (
          <div>
            <p className="text-ink-muted text-sm">Description</p>
            <p className="text-ink whitespace-pre-wrap">{event.description}</p>
          </div>
        )}

        {event.sourceName && (
          <div className="flex flex-wrap gap-2">
            <span
              className="inline-block text-xs px-2 py-0.5 rounded-full"
              style={{
                backgroundColor: colorWithAlpha(event.sourceColor || '#6366f1'),
                color: tinted(event.sourceColor || '#6366f1'),
              }}
            >
              {formatCalendarLabel(event.sourceName)}
            </span>
            {event.sourceCalendarName && event.sourceCalendarName !== event.sourceName && (
              <span
                className="inline-block text-xs px-2 py-0.5 rounded-full"
                style={{
                  backgroundColor: colorWithAlpha(event.sourceCalendarColor || event.sourceColor || '#6366f1'),
                  color: tinted(event.sourceCalendarColor || event.sourceColor || '#6366f1'),
                }}
              >
                {formatCalendarLabel(event.sourceCalendarName)}
              </span>
            )}
          </div>
        )}

        {mayEdit && !canEdit && <p className="text-ink-muted">This calendar is subscribed by link, so change the event where it was created.</p>}
        {canEdit && (
          <div className="hz-dialog-actions">
            <button type="button" className="hz-button hz-button--ghost text-negative" onClick={() => setDeleting(true)}>Delete</button>
            <button type="button" className="hz-button hz-button--primary" onClick={() => setEditing(true)}>Edit</button>
          </div>
        )}
      </div>
      {deleting && (repeats
        ? <DeleteRepeating title={event.title} remove={remove} onClose={() => setDeleting(false)} />
        : <ConfirmDialog title={`Delete ${event.title}?`} message="It goes away for everyone. It cannot be undone." action="Delete" danger onConfirm={() => remove()} onClose={() => setDeleting(false)} />)}
    </Dialog>
  );
}

function DeleteRepeating({ title, remove, onClose }: { title: string; remove: (which: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (which: string) => {
    setBusy(true);
    setError('');
    try {
      await remove(which);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete this event.');
      setBusy(false);
    }
  };
  return (
    <Dialog size="small" title={`Delete ${title}?`} description="This event repeats. What you delete goes away for everyone and cannot be undone." busy={busy} onClose={onClose}>
      <div role="group" aria-label="What to delete" className="grid gap-2">
        {([['one', 'Only this one'], ['following', 'This and later'], ['', 'Every one']] as const).map(([which, label]) => (
          <button key={label} type="button" disabled={busy} onClick={() => void run(which)} className="hz-button hz-button--danger">{label}</button>
        ))}
      </div>
      {error && <p role="alert" className="hz-form-error">{error}</p>}
      <div className="hz-dialog-actions"><button type="button" className="hz-button" disabled={busy} onClick={onClose}>Cancel</button></div>
    </Dialog>
  );
}
