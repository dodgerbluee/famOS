import { useState, type InputHTMLAttributes } from 'react';
import { api, type CalendarSource } from '../../api/client';
import { toastError } from '../../lib/toast';
import { useQuery } from '../../lib/query';
import { FormDialog } from '../ui/FormDialog';
import { SecretInput } from '../ui/SecretInput';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { formatCalendarLabel } from '../../lib/calendarDisplay';
import { useWebSocket } from '../../hooks/useWebSocket';
import { formatDate, useTimezone } from '../../lib/timezone';


const EMPTY_FORM = {
  name: '',
  type: 'local' as CalendarSource['type'],
  url: '',
  calendarName: '',
  username: '',
  password: '',
  color: '#7c83ff',
  syncInterval: 5,
  active: true,
};

const TYPES = [
  { id: 'local', label: 'In Horizon', help: 'A calendar kept here. Nothing else is needed.' },
  { id: 'google_calendar', label: 'Google', help: 'Read-only. Paste the secret address in iCal format from the settings of your Google calendar.' },
  { id: 'ics_url', label: 'Link', help: 'Read-only. Paste the address of any calendar feed, such as a school or team calendar.' },
  { id: 'caldav', label: 'CalDAV', help: 'Changes go both ways. Works with iCloud, Nextcloud, Fastmail and others.' },
] as const;

function SourceDialog({ source, onClose }: { source: CalendarSource | null; onClose: () => void }) {
  const editing = source !== null;
  const [form, setForm] = useState(source ? {
    name: source.name, type: source.type, url: source.url, calendarName: source.calendarName || '',
    username: source.username || '', password: '', color: source.color, syncInterval: source.syncIntervalMin, active: source.active,
  } : EMPTY_FORM);
  const local = form.type === 'local';
  const path = '/api/calendar/sources';
  const save = () => {
    const { password, ...rest } = form;
    return source ? api.put(`${path}/${source.id}`, password ? form : rest) : api.post(path, form);
  };
  const text = (key: 'name' | 'url' | 'calendarName' | 'username', label: string, props?: InputHTMLAttributes<HTMLInputElement>) => (
    <label className="hz-field">{label}<input type="text" className="hz-input" value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} {...props} /></label>
  );
  return (
    <FormDialog
      title={source ? `Edit ${source.name}` : 'Add a calendar'}
      action={source ? 'Save' : 'Add calendar'}
      save={save}
      canSave={Boolean(form.name.trim())}
      remove={source ? { action: 'Remove', title: `Remove ${source.name}?`, message: local ? 'All its events are deleted. It cannot be undone.' : 'Its events go away in Horizon. The calendar itself stays where it is.', run: () => api.delete(`${path}/${source.id}`) } : undefined}
      onClose={onClose}
    >
      {text('name', 'Name', { required: true })}
      {!(editing && local) && (
        <div role="group" aria-label="Kind of calendar" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {TYPES.filter(({ id }) => !editing || id !== 'local').map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={form.type === id} onClick={() => setForm({ ...form, type: id })} className="hz-button">{label}</button>
          ))}
        </div>
      )}
      <p className="text-ink-muted">{TYPES.find(({ id }) => id === form.type)?.help}</p>
      {!local && text('url', form.type === 'caldav' ? 'Address of the account or calendar' : 'Calendar address', { type: 'url', required: true, placeholder: 'https://' })}
      {form.type === 'caldav' && <>
        <div className="grid gap-4 sm:grid-cols-2">
          {text('username', 'Username', { autoComplete: 'off' })}
          <SecretInput label="Password" saved={source?.type === 'caldav'} value={form.password} onChange={(password) => setForm({ ...form, password })} />
        </div>
        {text('calendarName', 'Only this calendar', { placeholder: 'Every calendar in the account' })}
      </>}
      {!local && (
        <label className="hz-field">Check for changes every (minutes)
          <input type="number" min={1} required className="hz-input" value={form.syncInterval || ''} onChange={(event) => setForm({ ...form, syncInterval: Number(event.target.value) })} />
        </label>
      )}
      <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />Show this calendar</label>
      <label className="flex min-h-11 items-center gap-3"><input type="color" value={form.color} onChange={(event) => setForm({ ...form, color: event.target.value })} className="h-11 w-14 cursor-pointer rounded-control border border-border bg-panel p-1" />Color</label>
    </FormDialog>
  );
}

export function SourceManager() {
  const { data: sources, error, refetch } = useQuery<CalendarSource[]>('/api/calendar/sources', () => api.get('/api/calendar/sources'));
  const [open, setOpen] = useState<CalendarSource | 'new' | null>(null);
  const [syncing, setSyncing] = useState(false);
  const timezone = useTimezone();

  useWebSocket((msg) => {
    if (msg.type !== 'calendar_synced' && msg.type !== 'calendar_sync_error') return;
    setSyncing(false);
    refetch();
  });

  const syncAll = () => {
    setSyncing(true);
    api.post('/api/calendar/sync', {}).catch((err) => {
      setSyncing(false);
      toastError(err, 'Could not check the calendars.');
    });
  };
  const about = (source: CalendarSource) => [
    TYPES.find(({ id }) => id === source.type)?.label,
    source.calendarName && formatCalendarLabel(source.calendarName),
    source.lastSyncedAt && `updated ${formatDate(parseSqliteUtc(source.lastSyncedAt), timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`,
  ].filter(Boolean).join(' · ');

  return (
    <Section
      title="Calendars"
      action={<div className="flex flex-wrap gap-2">
        {sources?.some(({ type }) => type !== 'local') && <button type="button" className="hz-button" disabled={syncing} onClick={syncAll}>{syncing ? 'Checking…' : 'Check for changes'}</button>}
        <button type="button" className="hz-button" onClick={() => setOpen('new')}>Add calendar</button>
      </div>}
    >
      {error && <LoadError what="calendars" onRetry={refetch} shown={Boolean(sources)} />}
      {!sources && !error && <LoadingRows label="Loading calendars" />}
      {sources?.length === 0 && <p className="py-3 text-ink-muted">No calendars yet.</p>}
      <div className="hz-rows">
        {sources?.map((source) => (
          <SettingRow
            key={source.id}
            title={<><span aria-hidden="true" className="size-3 shrink-0 rounded-full" style={{ backgroundColor: source.color }} />{source.name}</>}
            badge={<Badge status={source.lastError ? 'error' : source.active ? 'on' : 'off'} />}
            about={<>{about(source)}{source.lastError && <span className="block text-negative">Not up to date: {source.lastError}</span>}</>}
          >
            <button type="button" className="hz-button" aria-label={`Edit ${source.name}`} onClick={() => setOpen(source)}>Edit</button>
          </SettingRow>
        ))}
      </div>
      {open && <SourceDialog source={open === 'new' ? null : open} onClose={() => { setOpen(null); refetch(); }} />}
    </Section>
  );
}

function parseSqliteUtc(value: string) {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    return value.replace(' ', 'T') + 'Z';
  }
  return value;
}
