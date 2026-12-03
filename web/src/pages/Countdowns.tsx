import { useMemo, useState } from 'react';
import { api, type CalendarEvent, type Countdown, type CountdownPayload, type DashboardPayload } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../lib/query';

const filters = [
  { value: 'all', label: 'All' },
  { value: 'birthday', label: 'Birthdays' },
  { value: 'anniversary', label: 'Anniversaries' },
  { value: 'holiday', label: 'Holidays' },
  { value: 'event', label: 'Events' },
] as const;
type Filter = typeof filters[number]['value'];

const holidayOptions = [
  { id: 'new-year', label: "New Year's Day", icon: '🎉' },
  { id: 'july-fourth', label: 'Independence Day', icon: '🎆' },
  { id: 'halloween', label: 'Halloween', icon: '🎃' },
  { id: 'thanksgiving', label: 'Thanksgiving', icon: '🦃' },
  { id: 'christmas', label: 'Christmas', icon: '🎄' },
];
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
  const { data, error } = useQuery<CountdownPayload>('/api/countdowns', () => api.get('/api/countdowns'), { staleTime: 10_000, refetchInterval: 300_000 });
  const { data: dashboard } = useQuery<DashboardPayload>('/api/dashboard', () => api.get('/api/dashboard'), { staleTime: 30_000 });
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [holidayOpen, setHolidayOpen] = useState(false);
  const [draft, setDraft] = useState<CountdownDraft>(emptyDraft);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canManage = hasPermission('countdowns.manage');
  const countdowns = data?.countdowns ?? EMPTY_COUNTDOWNS;

  const visible = useMemo(() => countdowns.filter((countdown) => {
    if (!countdown.title.toLowerCase().includes(search.trim().toLowerCase())) return false;
    if (filter === 'all') return true;
    if (filter === 'event') return ['event', 'calendar', 'custom'].includes(countdown.category);
    return countdown.category === filter;
  }), [countdowns, filter, search]);
  const featured = visible[0];
  const rest = visible.slice(1);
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
    const enabled = data?.enabledHolidays ?? [];
    const next = enabled.includes(id) ? enabled.filter((key) => key !== id) : [...enabled, id];
    await api.put('/api/countdowns/preferences/holidays', { enabled: next });
    invalidateQuery('/api/countdowns');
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
      {!error && data && !featured && <div className="grid min-h-[360px] place-items-center rounded-card border border-dashed border-border bg-panel/50 p-8 text-center"><div><div className="mb-3 text-5xl">✨</div><h2 className="text-xl font-semibold">Nothing in this view yet</h2><p className="mt-2 text-ink-muted">Upcoming calendar events with Birthday or Anniversary in the title appear here after sync.</p></div></div>}
      {featured && <div className="grid min-h-0 flex-1 gap-[var(--dashboard-gap)] xl:grid-cols-[minmax(0,1fr)_330px]">
        <div className="flex min-h-0 flex-col gap-[var(--dashboard-gap)]">
          <button onClick={() => canManage && openEdit(featured)} className="relative min-h-[230px] overflow-hidden rounded-card border border-border-subtle bg-gradient-to-br from-[#222641] to-[#171a28] p-6 text-left shadow-xl">
            <span className="absolute -bottom-20 -right-10 h-64 w-64 rounded-full border-[34px] border-white/[.035]" />
            <div className="relative flex h-full flex-col justify-between gap-8">
              <div><span className="inline-flex rounded-full bg-white/[.07] px-3 py-1.5 text-xs font-semibold text-ink-muted">{featured.icon || defaultIcon(featured.category)} Next up · {categoryLabel(featured.category)}</span><h2 className="mt-3 text-3xl font-bold tracking-tight text-ink">{featured.title}</h2><p className="mt-1 text-ink-muted">{displayDate(featured.eventDate)}</p></div>
              <div><div className="text-6xl font-black tracking-[-.06em] text-[#f4c8ed]">{featured.daysAway} <span className="text-base font-semibold tracking-normal text-ink-muted">{featured.daysAway === 1 ? 'day' : 'days'} to go</span></div><div className="mt-3 h-2 overflow-hidden rounded-full bg-white/[.07]"><i className="block h-full w-3/4 rounded-full bg-gradient-to-r from-brand to-highlight" /></div></div>
            </div>
          </button>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {rest.map((countdown) => <button key={countdown.id} onClick={() => canManage && openEdit(countdown)} className="flex min-h-[180px] flex-col justify-between rounded-card border border-border-subtle bg-panel-raised p-4 text-left transition-colors hover:bg-panel-hover">
              <div className="flex items-start justify-between gap-2"><span className="grid h-11 w-11 place-items-center rounded-xl bg-brand/10 text-xl">{countdown.icon || defaultIcon(countdown.category)}</span><span className="rounded-full bg-panel-hover px-2.5 py-1 text-[10px] font-bold text-ink-muted">{categoryLabel(countdown.category)}</span></div>
              <div><h3 className="font-semibold text-ink">{countdown.title}</h3><div className="mt-1 text-3xl font-extrabold tracking-tight text-ink">{countdown.daysAway} <span className="text-xs font-semibold text-ink-muted">days</span></div><p className="mt-1 text-[11px] text-ink-faint">{displayDate(countdown.eventDate)}</p></div>
            </button>)}
            {canManage && <button onClick={openNew} className="flex min-h-[180px] flex-col justify-between rounded-card border border-dashed border-border bg-panel/50 p-4 text-left text-ink-muted hover:bg-panel-hover"><span className="grid h-11 w-11 place-items-center rounded-xl bg-brand/10 text-xl">＋</span><div><h3 className="font-semibold text-ink">Add something exciting</h3><p className="mt-1 text-xs">Vacation, concert, visit, or celebration</p></div></button>}
          </div>
        </div>
        <aside className="hidden flex-col gap-3 rounded-card border border-border-subtle bg-panel p-4 xl:flex">
          <div><p className="text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Home dashboard</p><h2 className="mt-1 font-semibold">Countdown card preview</h2></div>
          <div className="flex min-h-[250px] flex-col gap-3 rounded-card border border-border bg-canvas p-3"><div className="flex justify-between text-[10px] font-bold uppercase tracking-wide text-ink-faint"><span>Coming up</span><span>View all →</span></div><div className="flex flex-1 flex-col justify-between rounded-card border border-brand/20 bg-gradient-to-br from-brand/10 to-highlight/5 p-4"><div><span className="text-xs text-ink-muted">{featured.icon} {categoryLabel(featured.category)}</span><h3 className="mt-3 font-semibold">{featured.title}</h3></div><p><strong className="text-3xl">{featured.daysAway}</strong> <span className="text-ink-muted">days</span></p></div>{rest.slice(0, 2).map((item) => <div key={item.id} className="flex justify-between border-b border-border-subtle pb-2 text-xs"><span>{item.icon} {item.title}</span><b>{item.daysAway}d</b></div>)}</div>
        </aside>
      </div>}

      {dialogOpen && <div className="fixed inset-0 z-[120] grid place-items-center bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setDialogOpen(false); }}><div role="dialog" aria-modal="true" className="w-full max-w-lg rounded-dialog border border-border bg-panel-raised p-5 shadow-2xl">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-xl font-semibold">{editingId ? 'Edit countdown' : 'New countdown'}</h2><button onClick={() => setDialogOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-control text-2xl text-ink-muted">×</button></div>
        <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Category</span><select value={draft.category} onChange={(event) => { const category = event.target.value as CountdownDraft['category']; setDraft({ ...draft, category, icon: defaultIcon(category), calendarEventId: '' }); }} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="event">Event</option><option value="calendar">From calendar</option><option value="birthday">Birthday</option><option value="anniversary">Anniversary</option><option value="custom">Custom</option></select></label>
        {draft.category === 'calendar' && <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Calendar event</span><select value={draft.calendarEventId} onChange={(event) => selectCalendarEvent(event.target.value)} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="">Choose an upcoming event…</option>{events.map((event: CalendarEvent) => <option key={event.id} value={event.id}>{event.title} · {new Date(event.startAt).toLocaleDateString()}</option>)}</select></label>}
        <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">What are we counting down to?</span><input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink outline-none focus:border-brand" placeholder="Summer vacation" /></label>
        <div className="grid grid-cols-[1fr_90px] gap-3"><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Date</span><input type="date" value={draft.eventDate} onChange={(event) => setDraft({ ...draft, eventDate: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink" /></label><label><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Icon</span><input value={draft.icon} onChange={(event) => setDraft({ ...draft, icon: event.target.value })} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-center text-xl text-ink" /></label></div>
        <div className="mt-5 flex justify-between gap-2"><div>{editingId && <button onClick={remove} className="min-h-11 rounded-control px-3 font-semibold text-negative">Delete</button>}</div><div className="flex gap-2"><button onClick={() => setDialogOpen(false)} className="min-h-11 rounded-control border border-border px-4 font-semibold text-ink-muted">Cancel</button><button disabled={saving || !draft.title.trim() || !draft.eventDate} onClick={save} className="min-h-11 rounded-control bg-brand px-4 font-semibold text-white disabled:opacity-40">{saving ? 'Saving…' : editingId ? 'Save' : 'Create countdown'}</button></div></div>
      </div></div>}

      {holidayOpen && <div className="fixed inset-0 z-[120] grid place-items-center bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setHolidayOpen(false); }}><div role="dialog" aria-modal="true" className="w-full max-w-md rounded-dialog border border-border bg-panel-raised p-5 shadow-2xl"><div className="mb-4 flex items-center justify-between"><div><h2 className="text-xl font-semibold">Holidays</h2><p className="mt-1 text-sm text-ink-muted">Choose which holidays appear automatically.</p></div><button onClick={() => setHolidayOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-control text-2xl text-ink-muted">×</button></div><div className="flex flex-col gap-2">{holidayOptions.map((holiday) => { const enabled = data?.enabledHolidays.includes(holiday.id); return <button key={holiday.id} onClick={() => toggleHoliday(holiday.id)} className="flex min-h-14 items-center justify-between rounded-control border border-border-subtle bg-panel px-3 text-left"><span className="flex items-center gap-3"><span className="text-xl">{holiday.icon}</span><b>{holiday.label}</b></span><span className={`h-7 w-12 rounded-full p-1 transition-colors ${enabled ? 'bg-brand' : 'bg-panel-hover'}`}><i className={`block h-5 w-5 rounded-full bg-white transition-transform ${enabled ? 'translate-x-5' : ''}`} /></span></button>; })}</div></div></div>}
    </div>
  );
}
