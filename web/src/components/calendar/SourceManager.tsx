import { Dialog } from '../ui/Dialog';
import { useEffect, useState } from 'react';
import { api, type CalendarSource } from '../../api/client';
import { toastError } from '../../lib/toast';
import { askConfirm } from '../../lib/confirm';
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

interface SourceFormProps {
  form: typeof EMPTY_FORM;
  setForm: (form: typeof EMPTY_FORM) => void;
  onSubmit: (event: React.FormEvent) => void;
  /** Editing keeps the saved password when the field stays empty. */
  editing?: boolean;
  error: string;
  saving: boolean;
}

function SourceForm({ form, setForm, onSubmit, editing = false, error, saving }: SourceFormProps) {
  const local = form.type === 'local';
  const text = (key: 'name' | 'url' | 'calendarName' | 'username' | 'password', label: string, props?: React.InputHTMLAttributes<HTMLInputElement>) => (
    <label className="hz-field">{label}<input type="text" className="hz-input" value={form[key]} onChange={(event) => setForm({ ...form, [key]: event.target.value })} {...props} /></label>
  );
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {text('name', 'Name', { required: true })}
      {!(editing && local) && (
        <div role="group" aria-label="Kind of calendar" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {TYPES.filter(({ id }) => !editing || id !== 'local').map(({ id, label }) => (
            <button key={id} type="button" aria-pressed={form.type === id} onClick={() => setForm({ ...form, type: id })} className={`hz-button ${form.type === id ? 'hz-button--primary' : ''}`}>{label}</button>
          ))}
        </div>
      )}
      <p className="text-sm text-ink-muted">{TYPES.find(({ id }) => id === form.type)?.help}</p>
      {!local && text('url', form.type === 'caldav' ? 'Address of the account or calendar' : 'Calendar address', { type: 'url', required: true, placeholder: 'https://' })}
      {form.type === 'caldav' && <>
        <div className="grid gap-3 sm:grid-cols-2">
          {text('username', 'Username', { autoComplete: 'off' })}
          {text('password', 'Password', { type: 'password', autoComplete: 'new-password', placeholder: editing ? 'Unchanged' : undefined })}
        </div>
        {text('calendarName', 'Only this calendar (optional)', { placeholder: 'Every calendar in the account' })}
      </>}
      {!local && (
        <label className="hz-field">Check for changes every (minutes)
          <input type="number" min={1} className="hz-input" value={form.syncInterval} onChange={(event) => setForm({ ...form, syncInterval: Number(event.target.value) || 5 })} />
        </label>
      )}
      <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
        <input type="checkbox" className="size-5" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />Show this calendar
      </label>
      <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
        <input type="color" value={form.color} onChange={(event) => setForm({ ...form, color: event.target.value })} className="h-10 w-14 cursor-pointer rounded-control border border-border bg-panel p-1" />Color
      </label>
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <button type="submit" disabled={saving} className="hz-button hz-button--primary w-full">{saving ? 'Saving…' : editing ? 'Save Changes' : 'Add Calendar'}</button>
    </form>
  );
}

export function SourceManager() {
  const [sources, setSources] = useState<CalendarSource[]>([]);
  const [editingSource, setEditingSource] = useState<CalendarSource | null>(null);
  const [addError, setAddError] = useState('');
  const [adding, setAdding] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [syncingAll, setSyncingAll] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const timezone = useTimezone();

  const load = () => {
    api.get<CalendarSource[]>('/api/calendar/sources').then(setSources).catch((error) => toastError(error, 'Could not load calendars.'));
  };

  useEffect(load, []);

  useWebSocket((msg) => {
    if (msg.type !== 'calendar_synced' && msg.type !== 'calendar_sync_error') return;
    setSyncingAll(false);
    load();
  });

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adding) return;
    setAdding(true);
    setAddError('');
    try {
      await api.post('/api/calendar/sources', form);
      setForm({ ...EMPTY_FORM });
      setShowAddForm(false);
      load();
    } catch (error) {
      setAddError(error instanceof Error ? error.message : 'Could not add calendar source.');
    } finally {
      setAdding(false);
    }
  };

  const handleUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingSource) return;
    const payload: Record<string, unknown> = {
      name: form.name, type: form.type, url: form.url, calendarName: form.calendarName,
      username: form.username, color: form.color, syncInterval: form.syncInterval, active: form.active,
    };
    if (form.password) payload.password = form.password;
    setAdding(true);
    setAddError('');
    try {
      await api.put(`/api/calendar/sources/${editingSource.id}`, payload);
      setEditingSource(null);
      setForm({ ...EMPTY_FORM });
      load();
    } catch (error) {
      setAddError(error instanceof Error ? error.message : 'Could not save this calendar.');
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (source: CalendarSource) => {
    if (!(await askConfirm(`Remove “${source.name}” and all its events from Horizon?`, 'Remove'))) return;
    try {
      await api.delete(`/api/calendar/sources/${source.id}`);
      setEditingSource(null);
      load();
    } catch (error) {
      toastError(error, 'Could not remove this calendar.');
    }
  };

  const handleSyncAll = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    await api.post('/api/calendar/sync', {}).catch(() => setSyncingAll(false));
  };

  const openEdit = (src: CalendarSource) => {
    setEditingSource(src);
    setForm({
      name: src.name, type: src.type, url: src.url, calendarName: src.calendarName || '',
      username: src.username || '', password: '', color: src.color, syncInterval: src.syncIntervalMin, active: src.active,
    });
  };

  return (
    <div className="bg-panel rounded-2xl p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-ink">Calendars</h2>
        <button
          onClick={handleSyncAll}
          disabled={syncingAll}
          className="text-brand-soft text-sm font-medium px-3 py-2 min-h-[44px] disabled:opacity-50"
        >
          {syncingAll ? 'Syncing...' : 'Sync All'}
        </button>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {sources.map((src) => (
          <button
            key={src.id}
            onClick={() => openEdit(src)}
            className="bg-panel-raised rounded-xl p-3 text-left transition-colors hover:bg-panel-hover active:scale-[0.98] transition-transform"
          >
            <div className="flex items-center gap-2 mb-1.5">
              <div className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: src.color }} />
              <p className="text-ink font-medium text-sm truncate">{src.name}</p>
            </div>
            <p className="text-ink-muted text-xs">
              {TYPES.find(({ id }) => id === src.type)?.label}
              {src.calendarName && ` · ${formatCalendarLabel(src.calendarName)}`}
            </p>
            {src.lastSyncedAt && (
              <p className="text-ink-muted text-xs mt-1">
                Updated {formatDate(parseSqliteUtc(src.lastSyncedAt), timezone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </p>
            )}
            {!src.active && <p className="text-negative text-xs mt-1">Disabled</p>}
            {src.lastError && <p className="text-negative text-xs mt-1">Not up to date: {src.lastError}</p>}
          </button>
        ))}

        {showAddForm ? (
          <Dialog title="New calendar" onClose={() => { if (!adding) { setShowAddForm(false); setForm({ ...EMPTY_FORM }); setAddError(''); } }}>
            <SourceForm form={form} setForm={setForm} onSubmit={handleAdd} error={addError} saving={adding} />
          </Dialog>
        ) : (
          <button
            onClick={() => setShowAddForm(true)}
            className="bg-panel-raised rounded-xl p-3 flex flex-col items-center justify-center gap-2 text-ink-muted hover:text-ink hover:bg-panel-hover transition-colors min-h-[100px] border-2 border-dashed border-panel-hover"
          >
            <span className="text-2xl leading-none">+</span>
            <span className="text-sm font-medium">Add Calendar</span>
          </button>
        )}
      </div>

      {editingSource && (
        <Dialog title={`Edit ${editingSource.name}`} onClose={() => { if (!adding) { setEditingSource(null); setForm({ ...EMPTY_FORM }); setAddError(''); } }}>
          <SourceForm form={form} setForm={setForm} onSubmit={handleUpdate} editing error={addError} saving={adding} />
          <button type="button" disabled={adding} className="hz-button mt-3 text-negative" onClick={() => void handleDelete(editingSource)}>Remove calendar</button>
        </Dialog>
      )}
    </div>
  );
}

function parseSqliteUtc(value: string) {
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) {
    return value.replace(' ', 'T') + 'Z';
  }
  return value;
}
