import { useEffect, useRef, useState } from 'react';
import { api, type CalendarEvent, type CalendarSource, type RemoteCalendar } from '../../api/client';
import { getDateKey, useTimezone } from '../../lib/timezone';

interface AddEventFormProps {
  defaultDate: Date;
  sources: CalendarSource[];
  onCreated: (event: CalendarEvent) => void;
  onCancel: () => void;
}

interface DropdownOption {
  value: string;
  label: string;
}

function Dropdown({ value, options, onChange, disabled, placeholder }: {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', handler);
    return () => document.removeEventListener('pointerdown', handler);
  }, [open]);

  const selected = options.find((o) => o.value === value);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => !disabled && setOpen(!open)}
        className={`w-full text-left bg-surface-light rounded-xl px-4 py-3 pr-11 outline-none focus:ring-2 focus:ring-primary border border-transparent focus:border-primary/40 disabled:opacity-50 ${
          selected ? 'text-text-bright' : 'text-text-dim'
        }`}
      >
        {selected?.label || placeholder || 'Select...'}
      </button>
      <span className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-text-dim">
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" aria-hidden="true">
          <path d="M5 7.5L10 12.5L15 7.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      {open && options.length > 0 && (
        <div className="absolute z-50 mt-1 w-full rounded-xl bg-surface-lighter border border-surface-lighter shadow-lg overflow-hidden max-h-48 overflow-y-auto">
          {options.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => { onChange(opt.value); setOpen(false); }}
              className={`w-full text-left px-4 py-3 text-sm transition-colors ${
                opt.value === value
                  ? 'bg-primary/20 text-text-bright'
                  : 'text-text-bright hover:bg-surface-light'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function AddEventForm({ defaultDate, sources, onCreated, onCancel }: AddEventFormProps) {
  const timezone = useTimezone();
  const dateStr = getDateKey(defaultDate, timezone);
  const activeSources = sources.filter((source) => source.active);

  const [chosenSourceId, setSourceId] = useState('');
  const selectedSource = activeSources.find(source => source.id === chosenSourceId) ?? activeSources[0];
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
  const [date, setDate] = useState(dateStr);
  const [endDate, setEndDate] = useState(dateStr);
  const [allDay, setAllDay] = useState(false);
  const [startTime, setStartTime] = useState('09:00');
  const [endTime, setEndTime] = useState('10:00');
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
    if (!date || (allDay ? !endDate : !startTime || !endTime)) {
      setError('Enter a valid date and time');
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
      const startAt = allDay ? `${date}T00:00` : `${date}T${startTime}`;
      const endAt = allDay ? `${endDate}T23:59` : `${date}T${endTime}`;

      if (!allDay && endAt <= startAt) {
        setError('End time must be after start time');
        setSaving(false);
        return;
      }
      if (allDay && endDate < date) {
        setError('End date must be on or after start date');
        setSaving(false);
        return;
      }

      const ev = await api.post<CalendarEvent>('/api/calendar/events', {
        sourceId,
        calendarName: selectedCalendarName,
        title: title.trim(),
        description: description.trim(),
        location: location.trim(),
        startAt,
        endAt: endAt || undefined,
        allDay,
      });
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
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          handleSubmit();
        }}
        className="max-h-full w-full max-w-lg overflow-y-auto rounded-2xl bg-surface p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-text-bright">New Event</h3>
          <button
            type="button"
            onClick={onCancel}
            className="flex min-h-[44px] min-w-[44px] items-center justify-center text-2xl leading-none text-text-dim"
          >
            ×
          </button>
        </div>

        <div>
          <label className="block text-sm text-text-dim mb-1">Calendar</label>
          <Dropdown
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
          {selectedSource && !isCaldav && (
            <p className="mt-1 text-xs text-text-dim">Events added to this feed are saved in Horizon only.</p>
          )}
        </div>

        {sourceId && isCaldav && (
          <div>
            <label className="block text-sm text-text-dim mb-1">Calendar Option</label>
            <Dropdown
              value={selectedCalendarName}
              options={calendarOptions}
              onChange={setChosenCalendar}
              disabled={loadingCalendars || remoteCalendars.length === 0}
              placeholder={loadingCalendars ? 'Loading...' : 'Select...'}
            />
            <p className="text-text-dim text-xs mt-1">
              {loadingCalendars
                ? 'Loading remote calendars...'
                : remoteCalendars.length > 0
                  ? 'This is the specific calendar the event will be saved to.'
                  : discoveryError || 'No remote calendars found for this source.'}
            </p>
          </div>
        )}

        <div>
          <label className="block text-sm text-text-dim mb-1">Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Event title"
            autoFocus
            className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <label className="flex items-center gap-3 py-1">
        <div
          role="switch"
          aria-checked={allDay}
          onClick={() => setAllDay(!allDay)}
          className={`relative w-11 h-6 rounded-full cursor-pointer transition-colors ${
            allDay ? 'bg-primary' : 'bg-surface-lighter'
          }`}
        >
          <div
            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
              allDay ? 'translate-x-5' : ''
            }`}
          />
        </div>
        <span className="text-sm text-text-bright">All day</span>
        </label>

        {allDay ? (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm text-text-dim mb-1">Start Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                  setDate(e.target.value);
                  if (e.target.value > endDate) setEndDate(e.target.value);
                }}
                className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
            <div>
              <label className="block text-sm text-text-dim mb-1">End Date</label>
              <input
                type="date"
                value={endDate}
                min={date}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
          </div>
        ) : (
          <>
            <div>
              <label className="block text-sm text-text-dim mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => {
                setDate(e.target.value);
                if (e.target.value > endDate) setEndDate(e.target.value);
              }}
                className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-sm text-text-dim mb-1">Start</label>
                <input
                  type="time"
                  value={startTime}
                  onChange={(e) => setStartTime(e.target.value)}
                  className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
              <div>
                <label className="block text-sm text-text-dim mb-1">End</label>
                <input
                  type="time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
                />
              </div>
            </div>
          </>
        )}

        <div>
          <label className="block text-sm text-text-dim mb-1">Location</label>
          <input
            type="text"
            value={location}
            onChange={(e) => setLocation(e.target.value)}
            placeholder="Optional"
            className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary"
          />
        </div>

        <div>
          <label className="block text-sm text-text-dim mb-1">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional"
            rows={2}
            className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary resize-none"
          />
        </div>

        {error && <p role="alert" className="text-accent-red text-sm">{error}</p>}
        {!activeSources.length && <p className="text-text-dim text-sm">Add or enable a calendar in Settings before creating events.</p>}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={saving || activeSources.length === 0 || !sourceId || (isCaldav && loadingCalendars) || (isCaldav && remoteCalendars.length > 0 && !selectedCalendarName)}
            className="flex-1 bg-primary text-white font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform disabled:opacity-50"
          >
            {saving ? 'Creating...' : 'Add Event'}
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-3 rounded-xl text-text-dim font-medium min-h-[48px]"
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
