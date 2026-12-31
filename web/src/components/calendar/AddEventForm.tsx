import { FormDialog } from '../ui/FormDialog';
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
    <Select aria-label={label} value={value} onValueChange={(value) => onChange(value)} disabled={disabled} className="hz-input">
      {!value && <option value="">{placeholder ?? 'Choose…'}</option>}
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

  const save = async () => {
    const problem = timesProblem(times);
    if (problem) throw new Error(problem);
    const event = await api.post<CalendarEvent>('/api/calendar/events', {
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
    onCreated(event);
  };

  const sourceOptions: DropdownOption[] = activeSources.map((s) => ({ value: s.id, label: s.name }));
  const calendarOptions: DropdownOption[] = remoteCalendars.map((c) => ({ value: c.name, label: c.name }));

  return (
    <FormDialog
      title="Add an event"
      action="Add event"
      canSave={Boolean(title.trim() && sourceId) && !loadingCalendars}
      save={save}
      onClose={onCancel}
    >
      <label className="hz-field">Title<input className="hz-input" required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
      <EventTimeFields times={times} onChange={setTimes} />
      <RepeatFields value={repeat} onChange={setRepeat} firstDay={times.startDate} />
      <div className="hz-field"><span>Calendar</span>
        <Dropdown
          label="Calendar"
          value={sourceId}
          options={sourceOptions}
          onChange={(id) => {
            if (id === sourceId) return;
            setSourceId(id);
            setChosenCalendar('');
            setDiscovery(undefined);
          }}
          placeholder="No calendars"
          disabled={sourceOptions.length === 0}
        />
        {!activeSources.length && <span>Add a calendar in Settings first.</span>}
        {selectedSource && !isCaldav && selectedSource.type !== 'local' && <span>Events added to this feed are saved in Horizon only.</span>}
      </div>
      {sourceId && isCaldav && (
        <div className="hz-field"><span>Which calendar in this account</span>
          <Dropdown
            label="Which calendar in this account"
            value={selectedCalendarName}
            options={calendarOptions}
            onChange={setChosenCalendar}
            disabled={loadingCalendars || remoteCalendars.length === 0}
            placeholder={loadingCalendars ? 'Loading…' : 'Choose…'}
          />
          {!loadingCalendars && remoteCalendars.length === 0 && <span>{discoveryError || 'No calendars found in this account.'}</span>}
        </div>
      )}
      <label className="hz-field">Location<input className="hz-input" value={location} onChange={(event) => setLocation(event.target.value)} /></label>
      <label className="hz-field">Description<textarea className="hz-input" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} /></label>
    </FormDialog>
  );
}
