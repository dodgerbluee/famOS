import { Dialog } from '../ui/Dialog';
import { Select } from '../ui/Select';
import { RepeatFields } from './RepeatFields';
import { NEVER, repeatPayload, type Repeat } from './repeats';
import { useEffect, useState } from 'react';
import { api, CALENDAR_TIMEOUT, type CalendarEvent, type CalendarSource, type RemoteCalendar } from '../../api/client';
import { EventTimeFields } from './EventTimeFields';
import { newTimes, timesPayload, timesProblem, type EventTimes } from './eventTimes';
import { formatTime, getDateKey, useTimezone } from '../../lib/timezone';

interface AddEventFormProps {
  defaultDate: Date;
  sources: CalendarSource[];
  onCreated: (event: CalendarEvent) => void;
  onCancel: () => void;
}

const LAST_CALENDAR = 'horizon-last-calendar';

function lastCalendar() {
  try {
    return localStorage.getItem(LAST_CALENDAR);
  } catch {
    return null;
  }
}

function rememberCalendar(id: string) {
  try {
    localStorage.setItem(LAST_CALENDAR, id);
  } catch {
    // Private browsing: the first calendar is offered again.
  }
}

interface DropdownOption {
  value: string;
  label: string;
}

function Dropdown({ label, value, options, onChange, disabled, placeholder }: {
  label: string;
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <Select aria-label={label} value={value} onValueChange={(value) => onChange(value)} disabled={disabled} className="w-full px-3 text-sm">
      {!value && <option value="">{placeholder ?? 'Select…'}</option>}
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </Select>
  );
}

export function AddEventForm({ defaultDate, sources, onCreated, onCancel }: AddEventFormProps) {
  const timezone = useTimezone();
  const dateStr = getDateKey(defaultDate, timezone);
  const activeSources = sources.filter((source) => source.active);

  const [chosenSourceId, setSourceId] = useState('');
  const selectedSource = activeSources.find(source => source.id === chosenSourceId) ?? activeSources.find(source => source.id === lastCalendar())
    ?? activeSources.find(source => source.type === 'local' || source.type === 'caldav') ?? activeSources[0];
  const sourceId = selectedSource?.id ?? '';
  const isCaldav = selectedSource?.type === 'caldav';
  const [discovery, setDiscovery] = useState<{ sourceId: string; calendars: RemoteCalendar[]; error?: string }>();
  const [chosenCalendar, setChosenCalendar] = useState('');
  const remoteCalendars = discovery?.sourceId === sourceId ? discovery.calendars : [];
  const loadingCalendars = isCaldav && discovery?.sourceId !== sourceId;
  const discoveryError = discovery?.sourceId === sourceId ? discovery.error : undefined;
  const selectedCalendarName = remoteCalendars.find(calendar => calendar.name === chosenCalendar)?.name
    ?? remoteCalendars.find(calendar => calendar.name === selectedSource?.calendarName)?.name
    ?? remoteCalendars[0]?.name ?? '';
  const [title, setTitle] = useState('');
  const [times, setTimes] = useState<EventTimes>(() => newTimes(dateStr, getDateKey(new Date(), timezone) === dateStr
    ? formatTime(new Date(), timezone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : undefined));
  const [repeat, setRepeat] = useState<Repeat>(NEVER);
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!sourceId || !isCaldav) return;
    let current = true;
    api.get<RemoteCalendar[]>(`/api/calendar/sources/${sourceId}/remote-calendars`)
      .then(calendars => {
        if (current) setDiscovery({ sourceId, calendars });
      })
      .catch(error => {
        if (current) setDiscovery({
          sourceId,
          calendars: [],
          error: error instanceof Error ? error.message : 'Failed to load calendars',
        });
      });
    return () => { current = false; };
  }, [sourceId, isCaldav]);

  const handleSubmit = async () => {
    if (saving || loadingCalendars) return;
    const problem = timesProblem(times);
    if (problem) {
      setError(problem);
      return;
    }
    if (!title.trim()) {
      setError('Title is required');
      return;
    }
    if (!sourceId) {
      setError('Choose a calendar');
      return;
    }
    if (isCaldav && remoteCalendars.length > 0 && !selectedCalendarName) {
      setError('Choose a calendar option');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const ev = await api.post<CalendarEvent>('/api/calendar/events', {
        sourceId,
        calendarName: selectedCalendarName,
        title: title.trim(),
        description: description.trim(),
        location: location.trim(),
        repeat: repeatPayload(repeat, times.startDate),
        repeatUntil: repeat.repeat ? repeat.until : '',
        ...timesPayload(times),
      }, CALENDAR_TIMEOUT);
      rememberCalendar(sourceId);
      onCreated(ev);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create event');
    } finally {
      setSaving(false);
    }
  };

  const sourceOptions: DropdownOption[] = activeSources.map((s) => ({ value: s.id, label: s.name }));
  const calendarOptions: DropdownOption[] = remoteCalendars.map((c) => ({ value: c.name, label: c.name }));

  return (
    <Dialog keepsTyping title="New event" onClose={() => { if (!saving) onCancel(); }}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
        className="space-y-3"
      >
        <div>
          <p className="block text-sm text-ink-muted mb-1">Calendar</p>
          <Dropdown
            label="Calendar"
            value={sourceId}
            options={sourceOptions}
            onChange={(id) => {
              if (id === sourceId) return;
              setSourceId(id);
              setChosenCalendar('');
              setDiscovery(undefined);
              setError('');
            }}
            placeholder="No active calendars"
            disabled={sourceOptions.length === 0}
          />
          {selectedSource && !isCaldav && selectedSource.type !== 'local' && (
            <p className="mt-1 text-xs text-ink-muted">Events added to this feed are saved in Horizon only.</p>
          )}
        </div>

        {sourceId && isCaldav && (
          <div>
            <p className="block text-sm text-ink-muted mb-1">Which calendar in this account</p>
            <Dropdown
              label="Which calendar in this account"
              value={selectedCalendarName}
              options={calendarOptions}
              onChange={setChosenCalendar}
              disabled={loadingCalendars || remoteCalendars.length === 0}
              placeholder={loadingCalendars ? 'Loading...' : 'Select...'}
            />
            <p className="text-ink-muted text-xs mt-1">
              {loadingCalendars
                ? 'Loading remote calendars...'
                : remoteCalendars.length > 0
                  ? 'This is the specific calendar the event will be saved to.'
                  : discoveryError || 'No remote calendars found for this source.'}
            </p>
          </div>
        )}

        <div>
          <label htmlFor="new-event-Title" className="block text-sm text-ink-muted mb-1">Title</label>
          <input id="new-event-Title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Event title"
            autoFocus
            className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
          />
        </div>

        <EventTimeFields times={times} onChange={setTimes} />

        <RepeatFields value={repeat} onChange={setRepeat} firstDay={times.startDate} />

        <div>
          <label htmlFor="new-event-Location" className="block text-sm text-ink-muted mb-1">Location</label>
          <input id="new-event-Location"
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Optional"
            className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand"
          />
        </div>

        <div>
          <label htmlFor="new-event-Description" className="block text-sm text-ink-muted mb-1">Description</label>
          <textarea id="new-event-Description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional"
            rows={2}
            className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand resize-none"
          />
        </div>

        {error && <p role="alert" className="text-negative text-sm">{error}</p>}
        {!activeSources.length && <p className="text-ink-muted text-sm">Add or enable a calendar in Settings before creating events.</p>}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={saving || activeSources.length === 0 || !sourceId || (isCaldav && loadingCalendars) || (isCaldav && remoteCalendars.length > 0 && !selectedCalendarName)}
            className="flex-1 bg-brand-strong text-white font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
          >
            {saving ? 'Creating...' : 'Add Event'}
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
    </Dialog>
  );
}
