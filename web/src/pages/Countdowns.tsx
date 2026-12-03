import { Select } from '../components/ui/Select';
import { useMemo, useState } from 'react';
import { api, type CalendarEvent, type Countdown, type CountdownPayload, type DashboardPayload } from '../api/client';
import { CountdownAvatars } from '../components/dashboard/CountdownAvatars';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQuery, setQueryData, useQuery } from '../lib/query';
import { getDateKey, useTimezone } from '../lib/timezone';

const filters = [
  { value: 'all', label: 'All' },
  { value: 'birthday', label: 'Birthdays' },
  { value: 'anniversary', label: 'Anniversaries' },
  { value: 'holiday', label: 'Holidays' },
  { value: 'event', label: 'Events' },
] as const;
type Filter = typeof filters[number]['value'];
type CountdownGroup = Exclude<Filter, 'all'>;

const nextCategories = [
  { group: 'holiday', label: 'Next holiday' },
  { group: 'birthday', label: 'Next birthday' },
  { group: 'anniversary', label: 'Next anniversary' },
  { group: 'event', label: 'Next event' },
] as const satisfies ReadonlyArray<{ group: CountdownGroup; label: string }>;

function countdownGroup(category: Countdown['category']): CountdownGroup {
  if (category === 'calendar' || category === 'custom') return 'event';
  return category;
}

const EMPTY_COUNTDOWNS: Countdown[] = [];

function displayDate(date: string) {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${date}T12:00:00`));
}

function categoryLabel(category: Countdown['category']) {
  if (category === 'calendar') return 'Calendar';
  return category.charAt(0).toUpperCase() + category.slice(1);
}

function defaultIcon(category: string) {
  if (category === 'birthday') return '🎂';
  if (category === 'anniversary') return '💍';
  if (category === 'holiday') return '🎉';
  if (category === 'calendar') return '📅';
  return '✨';
}

interface CountdownDraft {
  title: string;
  eventDate: string;
  category: Countdown['category'];
  icon: string;
  calendarEventId: string;
}

const emptyDraft = (): CountdownDraft => ({ title: '', eventDate: '', category: 'event', icon: '✨', calendarEventId: '' });

export function Countdowns() {
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const { data, error } = useQuery<CountdownPayload>('/api/countdowns', () => api.get('/api/countdowns'), { staleTime: 10_000, refetchInterval: 300_000 });
  const { data: dashboard } = useQuery<DashboardPayload>('/api/dashboard', () => api.get('/api/dashboard'), { staleTime: 30_000 });
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [holidayOpen, setHolidayOpen] = useState(false);
  const [savingHolidays, setSavingHolidays] = useState(false);
  const [holidayError, setHolidayError] = useState('');
  const [draft, setDraft] = useState<CountdownDraft>(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canManage = hasPermission('countdowns.manage');
  const countdowns = data?.countdowns ?? EMPTY_COUNTDOWNS;

  const today = getDateKey(new Date(), timezone);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return countdowns.filter((countdown) =>
      countdown.daysAway > 0 &&
      countdown.eventDate > today &&
      (filter === 'all' || countdownGroup(countdown.category) === filter) &&
      countdown.title.toLowerCase().includes(term),
    ).sort((a, b) => a.eventDate.localeCompare(b.eventDate));
  }, [countdowns, filter, search, today]);
  const next = nextCategories.flatMap(({ group, label }) => {
    const countdown = visible.find((item) => countdownGroup(item.category) === group);
    return countdown ? [{ countdown, label }] : [];
  });
  const featuredIds = new Set(next.map(({ countdown }) => countdown.id));
  const rest = visible.filter((countdown) => !featuredIds.has(countdown.id));
  const events = useMemo(() => (dashboard?.events ?? []).filter((event) => new Date(event.startAt).getTime() > Date.now()), [dashboard?.events]);

  const openNew = () => {
    setEditingId(null);
    setDraft(emptyDraft());
    setDialogOpen(true);
  };

  const openEdit = (countdown: Countdown) => {
    if (countdown.automatic) return;
    setEditingId(countdown.id);
    setDraft({ title: countdown.title, eventDate: countdown.eventDate, category: countdown.category, icon: countdown.icon, calendarEventId: countdown.calendarEventId ?? '' });
    setDialogOpen(true);
  };

  const selectCalendarEvent = (id: string) => {
    const event = events.find((item) => item.id === id);
    if (!event) {
      setDraft({ ...draft, calendarEventId: id });
      return;
    }
    const local = new Date(event.startAt);
    const date = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
    setDraft({ ...draft, calendarEventId: id, title: event.title, eventDate: date, icon: '📅' });
  };

  const save = async () => {
    if (!draft.title.trim() || !draft.eventDate) return;
    setSaving(true);
    try {
      if (editingId) await api.put(`/api/countdowns/${editingId}`, draft);
      else await api.post('/api/countdowns', draft);
      setDialogOpen(false);
      invalidateQuery('/api/countdowns');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!editingId || !window.confirm('Delete this countdown?')) return;
    await api.delete(`/api/countdowns/${editingId}`);
    setDialogOpen(false);
    invalidateQuery('/api/countdowns');
  };

  const toggleHoliday = async (id: string) => {
    if (!data || savingHolidays) return;
    const enabled = data.enabledHolidays;
    const next = enabled.includes(id) ? enabled.filter((key) => key !== id) : [...enabled, id];
    setSavingHolidays(true);
    setHolidayError('');
    try {
      const saved = await api.put<{ enabled: string[] }>('/api/countdowns/preferences/holidays', { enabled: next });
      setQueryData('/api/countdowns', { ...data, enabledHolidays: saved.enabled });
      invalidateQuery('/api/countdowns');
    } catch (error) {
      setHolidayError(error instanceof Error ? error.message : 'Could not save holidays.');
    } finally {
      setSavingHolidays(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[1500px] flex-col p-[var(--page-gutter)] pb-8">
      <header className="horizon-page-header mb-3 flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-faint">Things worth looking forward to</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">Countdowns</h1></div>
        <div className="flex items-center gap-2">{canManage && <button onClick={() => setHolidayOpen(true)} className="min-h-11 rounded-control border border-border bg-panel-raised px-3 text-sm font-semibold text-ink-muted">Holidays</button>}{canManage && <button onClick={openNew} className="min-h-11 rounded-control bg-brand px-4 font-semibold text-white">＋ Countdown</button>}</div>
      </header>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap rounded-control border border-border-subtle bg-panel p-1">
          {filters.map(({ value, label }) => (
            <button key={value} onClick={() => setFilter(value)} aria-pressed={filter === value} className={`min-h-9 rounded-lg px-2.5 text-xs font-semibold ${filter === value ? 'bg-panel-hover text-ink' : 'text-ink-muted'}`}>{label}</button>
          ))}
        </div>
        <input type="search" aria-label="Search countdowns" placeholder="Search countdowns" value={search} onChange={(event) => setSearch(event.target.value)} className="min-h-10 w-full rounded-control border border-border bg-panel px-3 text-ink sm:w-auto" />
      </div>

      <p className="mb-3 text-xs text-ink-muted">Calendar birthdays and anniversaries sync automatically. Include a starting year in parentheses, like Alexander’s Birthday (2001), to show the milestone number.</p>

      {error && <div className="rounded-card border border-negative/30 bg-negative/10 p-5 text-negative">Could not load countdowns.</div>}
      {!error && data && !visible.length && (
        <div className="grid min-h-[220px] place-items-center rounded-card border border-dashed border-border bg-panel/50 p-8 text-center">
          <h2 className="text-xl font-semibold">No upcoming countdowns in this view</h2>
        </div>
      )}
      {next.length > 0 && (
        <section aria-label="Next countdowns" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3">
          {next.map(({ countdown, label }) => (
            <CountdownCard
              key={countdown.id}
              countdown={countdown}
              nextLabel={label}
              onEdit={canManage && !countdown.automatic ? () => openEdit(countdown) : undefined}
            />
          ))}
        </section>
      )}
      {rest.length > 0 && (
        <section aria-labelledby="more-countdowns" className="mt-6">
          <h2 id="more-countdowns" className="mb-3 text-lg font-semibold text-ink">More upcoming countdowns</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-3">
            {rest.map((countdown) => (
              <CountdownCard
                key={countdown.id}
                countdown={countdown}
                onEdit={canManage && !countdown.automatic ? () => openEdit(countdown) : undefined}
              />
            ))}
          </div>
        </section>
      )}

      {dialogOpen && <div className="fixed inset-0 z-[120] grid place-items-center bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setDialogOpen(false); }}><div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-dialog border border-border bg-panel-raised p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-xl font-semibold">{editingId ? 'Edit countdown' : 'New countdown'}</h2><button onClick={() => setDialogOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-control text-2xl text-ink-muted">×</button></div>
        <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Category</span><Select value={draft.category} onChange={(event) => { const category = event.target.value as CountdownDraft['category']; setDraft({ ...draft, category, icon: defaultIcon(category), calendarEventId: '' }); }} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="event">Event</option><option value="calendar">From calendar</option><option value="birthday">Birthday</option><option value="anniversary">Anniversary</option><option value="custom">Custom</option></Select></label>
        {draft.category === 'calendar' && <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Calendar event</span><Select value={draft.calendarEventId} onChange={(event) => selectCalendarEvent(event.target.value)} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="">Choose an upcoming event…</option>{events.map((event: CalendarEvent) => <option key={event.id} value={event.id}>{event.title} · {new Date(event.startAt).toLocaleDateString()}</option>)}</Select></label>}
        <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">What are we counting down to?</span><input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink outline-none focus:border-brand" placeholder="Summer vacation" /></label>
        <div className="grid grid-cols-[1fr_90px] gap-3"><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Date</span><input type="date" value={draft.eventDate} onChange={(event) => setDraft({ ...draft, eventDate: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink" /></label><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Icon</span><input value={draft.icon} onChange={(event) => setDraft({ ...draft, icon: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-center text-xl text-ink" /></label></div>
        <div className="mt-5 flex justify-between gap-2"><div>{editingId && <button onClick={remove} className="min-h-11 rounded-control px-3 font-semibold text-negative">Delete</button>}</div><div className="flex gap-2"><button onClick={() => setDialogOpen(false)} className="min-h-11 rounded-control border border-border px-4 font-semibold text-ink-muted">Cancel</button><button disabled={saving || !draft.title.trim() || !draft.eventDate} onClick={save} className="min-h-11 rounded-control bg-brand px-4 font-semibold text-white disabled:opacity-40">{saving ? 'Saving…' : editingId ? 'Save' : 'Create countdown'}</button></div></div>
      </div></div>}

      {holidayOpen && (
        <div className="fixed inset-0 z-[120] grid place-items-center bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setHolidayOpen(false); }}>
          <div role="dialog" aria-modal="true" aria-label="Holidays" className="max-h-full w-full max-w-xl overflow-y-auto rounded-dialog border border-border bg-panel-raised p-4 shadow-2xl sm:p-5">
            <div className="mb-3 flex justify-between gap-3">
              <div><h2 className="text-xl font-semibold">Holidays</h2><p className="mt-1 text-sm text-ink-muted">Choose the holidays you want to count down to. U.S. federal holidays use observed workdays.</p></div>
              <button type="button" aria-label="Close holidays" onClick={() => setHolidayOpen(false)} className="size-10 shrink-0 rounded-control text-2xl text-ink-muted">×</button>
            </div>
            {holidayError && <p role="alert" className="mb-3 text-sm text-negative">{holidayError}</p>}
            <div className="grid gap-1.5 sm:grid-cols-2">
              {(data?.holidayOptions ?? []).map((holiday) => (
                <label key={holiday.id} className="flex min-h-11 items-center gap-3 rounded-control border border-border-subtle bg-panel px-3 py-2 text-sm">
                  <input type="checkbox" aria-label={holiday.label} disabled={savingHolidays} checked={data?.enabledHolidays.includes(holiday.id) ?? false} onChange={() => void toggleHoliday(holiday.id)} className="size-4 accent-brand" />
                  <span aria-hidden="true">{holiday.icon}</span>{holiday.label}
                </label>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


function CountdownCard({ countdown, nextLabel, onEdit }: { countdown: Countdown; nextLabel?: string; onEdit?: () => void }) {
  const className = `flex min-h-40 min-w-0 flex-col gap-4 rounded-card border border-border-subtle p-4 text-left ${nextLabel
    ? 'bg-gradient-to-br from-panel-hover to-panel'
    : 'bg-panel-raised'}`;
  const content = (
    <>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs font-semibold text-ink-muted">
        {countdown.category !== 'holiday' && countdown.avatars?.length
          ? <CountdownAvatars avatars={countdown.avatars} size="large" />
          : <span className="text-xl" aria-hidden="true">{countdown.icon || defaultIcon(countdown.category)}</span>}
        {nextLabel ?? categoryLabel(countdown.category)}
      </span>
      <span className="flex-1">
        <span className="block break-words text-lg font-bold text-ink">{countdown.title}</span>
        <time dateTime={countdown.eventDate} className="text-sm text-ink-muted">{displayDate(countdown.eventDate)}</time>
      </span>
      <span className="text-sm font-medium text-ink-muted">
        <strong className="text-3xl font-extrabold tabular-nums text-brand-soft">{countdown.daysAway}</strong>
        {' '}{countdown.daysAway === 1 ? 'day' : 'days'} to go
      </span>
    </>
  );
  return onEdit
    ? <button type="button" onClick={onEdit} className={`${className} hover:border-brand/40`}>{content}</button>
    : <article className={className}>{content}</article>;
}
