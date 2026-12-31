import { tinted } from '../../lib/tinted';
import { useState } from 'react';
import { api, CALENDAR_TIMEOUT, type CalendarEvent } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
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
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');

  const rule = readRepeat(event.recurrenceRule, timezone);
  const howOften = repeatLabel(rule.repeat, getCalendarEventDateKey(event, timezone), rule.days);
  const when = describeWhen(event, timezone, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const details = [when.hours, repeats && howOften].filter(Boolean).join(' · ');

  const handleDelete = async (which = '') => {
    setDeleting(true);
    setError('');
    try {
      await api.delete(`/api/calendar/events/${event.id}${which && `?repeats=${which}`}`, CALENDAR_TIMEOUT);
      onUpdated?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to delete');
      setConfirmDelete(false);
      setDeleting(false);
    }
  };

  if (editing) {
    return (
      <Dialog keepsTyping title="Edit event" onClose={onClose}>
        <EventEditor event={event} onCancel={() => setEditing(false)} onSaved={() => { onUpdated?.(); onClose(); }} />
      </Dialog>
    );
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
            <p className="text-ink-muted text-xs uppercase tracking-wide mb-0.5">Location</p>
            <p className="text-ink text-sm">{event.location}</p>
          </div>
        )}

        {event.description && (
          <div>
            <p className="text-ink-muted text-xs uppercase tracking-wide mb-0.5">Description</p>
            <p className="text-ink text-sm whitespace-pre-wrap">{event.description}</p>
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

        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        {mayEdit && !canEdit && <p className="text-sm text-ink-muted">This calendar is subscribed by link, so change the event where it was created.</p>}
        {canEdit && <div className="flex items-center gap-3 pt-2 border-t border-panel-hover">
          <button
            onClick={() => setEditing(true)}
            className="text-brand-soft text-sm font-medium min-h-[44px]"
          >
            Edit
          </button>
          {confirmDelete && repeats ? (
            <div role="group" aria-label="What to delete" className="ml-auto flex flex-wrap items-center justify-end gap-x-4">
              {([['one', 'Only this one'], ['following', 'This and later'], ['', 'Every one']] as const).map(([which, label]) => (
                <button key={label} type="button" disabled={deleting} onClick={() => handleDelete(which)} className="min-h-11 text-sm font-medium text-negative disabled:opacity-50">{label}</button>
              ))}
              <button type="button" onClick={() => setConfirmDelete(false)} className="min-h-11 text-sm text-ink-muted">Keep</button>
            </div>
          ) : confirmDelete ? (
            <div className="flex items-center gap-2 ml-auto">
              <span className="text-ink-muted text-sm">Delete?</span>
              <button
                onClick={() => handleDelete()}
                disabled={deleting}
                className="text-negative text-sm font-medium min-h-[44px] disabled:opacity-50"
              >
                {deleting ? 'Deleting...' : 'Yes'}
              </button>
              <button
                onClick={() => setConfirmDelete(false)}
                className="text-ink-muted text-sm min-h-[44px]"
              >
                No
              </button>
            </div>
          ) : (
            <button
              onClick={() => setConfirmDelete(true)}
              className="text-negative text-sm ml-auto min-h-[44px]"
            >
              Delete
            </button>
          )}
        </div>}
      </div>
    </Dialog>
  );
}
