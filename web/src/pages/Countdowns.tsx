import { Select } from '../components/ui/Select';
import { useMemo, useState } from 'react';
import { api, type CalendarEvent, type Countdown, type CountdownPayload, type DashboardPayload } from '../api/client';
import { CountdownBannerCard } from '../components/countdowns/CountdownBannerCard';
import { CountdownListItem } from '../components/countdowns/CountdownListItem';
import { CountdownViewToggle, type CountdownView } from '../components/countdowns/CountdownViewToggle';
import { compareCountdownDates, defaultCountdownIcon } from '../lib/countdowns';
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

const nextTypes = [
  { group: 'birthday', label: 'Next birthday' },
  { group: 'anniversary', label: 'Next anniversary' },
  { group: 'holiday', label: 'Next holiday' },
  { group: 'event', label: 'Next event' },
] as const;

function countdownGroup(category: Countdown['category']): CountdownGroup {
  if (category === 'calendar' || category === 'custom') return 'event';
  return category;
}

const EMPTY_COUNTDOWNS: Countdown[] = [];

const VIEW_STORAGE_KEY = 'famos.countdowns.view';

function savedCountdownView(): CountdownView {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'grid' ? 'grid' : 'list';
  } catch {
    return 'list';
  }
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
  const [view, setView] = useState<CountdownView>(savedCountdownView);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [dialogOpen, setDialogOpen] = useState(false);
  const [holidayOpen, setHolidayOpen] = useState(false);
  const [savingHolidays, setSavingHolidays] = useState(false);
  const [holidayError, setHolidayError] = useState('');
  const [savingHolidayPhoto, setSavingHolidayPhoto] = useState<string | null>(null);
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
    ).sort(compareCountdownDates);
  }, [countdowns, filter, search, today]);
  const nextUp = nextTypes.flatMap(({ group, label }) => {
    const countdown = visible.find(item => countdownGroup(item.category) === group);
    return countdown ? [{ countdown, label }] : [];
  });
  const events = useMemo(() => (dashboard?.events ?? []).filter((event) => new Date(event.startAt).getTime() > Date.now()), [dashboard?.events]);

  const changeView = (nextView: CountdownView) => {
    setView(nextView);
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, nextView);
    } catch {
      // The selection still works when storage is disabled.
    }
  };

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

  async function saveHolidayPhoto(id: string, file?: File) {
    if (!data || savingHolidayPhoto) return;
    setSavingHolidayPhoto(id);
    setHolidayError('');
    try {
      const photoUrl = file ? (await api.upload('/api/uploads', file)).url : '';
      const saved = await api.put<{ photoUrl: string }>(`/api/countdowns/preferences/holidays/${encodeURIComponent(id)}/photo`, { photoUrl });
      const holidayPhotos = { ...data.holidayPhotos };
      if (saved.photoUrl) holidayPhotos[id] = saved.photoUrl;
      else delete holidayPhotos[id];
      setQueryData('/api/countdowns', {
        ...data,
        holidayPhotos,
        countdowns: data.countdowns.map(item => item.id === `holiday:${id}` ? { ...item, bannerUrl: saved.photoUrl } : item),
      });
      invalidateQuery('/api/countdowns');
    } catch (error) {
      setHolidayError(error instanceof Error ? error.message : 'Could not save holiday photo.');
    } finally {
      setSavingHolidayPhoto(null);
    }
  }

  return (
    <div className="mx-auto flex min-h-full w-full max-w-[1500px] flex-col p-[var(--page-gutter)] pb-8">
      <header className="horizon-page-header mb-3 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight text-ink">Countdowns</h1>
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

      {error && <div className="rounded-card border border-negative/30 bg-negative/10 p-5 text-negative">Could not load countdowns.</div>}
      {nextUp.length > 0 && (
        <section aria-labelledby="next-countdowns" className="mb-4">
          <h2 id="next-countdowns" className="mb-2 text-lg font-semibold text-ink">Next Up</h2>
          <ul className="countdown-banner-grid countdown-banner-grid--next">
            {nextUp.map(({ countdown, label }) => (
              <li key={countdown.id}>
                <CountdownBannerCard
                  countdown={countdown}
                  nextLabel={label}
                  onEdit={canManage && !countdown.automatic ? () => openEdit(countdown) : undefined}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="upcoming-countdowns">
        <header className="mb-2 flex items-center justify-between gap-3">
          <h2 id="upcoming-countdowns" className="text-lg font-semibold text-ink">Upcoming countdowns</h2>
          <CountdownViewToggle view={view} onChange={changeView} />
        </header>
        {!error && data && !visible.length && (
          <p className="rounded-card border border-dashed border-border bg-panel/50 p-5 text-sm text-ink-muted">No upcoming countdowns in this view.</p>
        )}
        {visible.length > 0 && (
          <ul className={view === 'list' ? 'countdown-list' : 'countdown-banner-grid'}>
            {visible.map(countdown => {
              const onEdit = canManage && !countdown.automatic ? () => openEdit(countdown) : undefined;
              return (
                <li key={countdown.id}>
                  {view === 'list'
                    ? <CountdownListItem countdown={countdown} onEdit={onEdit} />
                    : <CountdownBannerCard countdown={countdown} onEdit={onEdit} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {dialogOpen && <div className="fixed inset-0 z-[120] grid place-items-center bg-black/70 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setDialogOpen(false); }}><div role="dialog" aria-modal="true" className="max-h-[calc(100dvh-2rem)] w-full max-w-lg overflow-y-auto rounded-dialog border border-border bg-panel-raised p-4 shadow-2xl sm:p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="text-xl font-semibold">{editingId ? 'Edit countdown' : 'New countdown'}</h2><button onClick={() => setDialogOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-control text-2xl text-ink-muted">×</button></div>
        <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Category</span><Select value={draft.category} onValueChange={(value) => { const category = value as CountdownDraft['category']; setDraft({ ...draft, category, icon: defaultCountdownIcon(category), calendarEventId: '' }); }} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="event">Event</option><option value="calendar">From calendar</option><option value="birthday">Birthday</option><option value="anniversary">Anniversary</option><option value="custom">Custom</option></Select></label>
        {draft.category === 'calendar' && <label className="mb-3 block"><span className="mb-1 block text-[10px] font-bold uppercase tracking-[.14em] text-ink-faint">Calendar event</span><Select value={draft.calendarEventId} onValueChange={(value) => selectCalendarEvent(value)} className="min-h-12 w-full rounded-control border border-border bg-panel px-3 text-ink"><option value="">Choose an upcoming event…</option>{events.map((event: CalendarEvent) => <option key={event.id} value={event.id}>{event.title} · {new Date(event.startAt).toLocaleDateString()}</option>)}</Select></label>}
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
              {(data?.holidayOptions ?? []).map(holiday => {
                const photo = data?.holidayPhotos?.[holiday.id];
                const photoPending = savingHolidayPhoto === holiday.id;
                return (
                  <div key={holiday.id} className="space-y-1 rounded-control border border-border-subtle bg-panel px-3 py-2">
                    <label className="flex min-h-9 items-center gap-2 text-sm">
                      <input type="checkbox" aria-label={holiday.label} disabled={savingHolidays || Boolean(savingHolidayPhoto)} checked={data?.enabledHolidays.includes(holiday.id) ?? false} onChange={() => void toggleHoliday(holiday.id)} className="size-4 shrink-0 accent-brand" />
                      <span aria-hidden="true">{holiday.icon}</span>{holiday.label}
                    </label>
                    <div className="flex flex-wrap items-center gap-x-2">
                      {photo && <img src={photo} alt="" className="h-9 w-12 rounded-md bg-canvas object-contain" />}
                      <label className="inline-flex min-h-9 cursor-pointer items-center rounded-control px-1 text-xs font-semibold text-brand-soft focus-within:ring-2 focus-within:ring-brand">
                        {photoPending ? 'Saving…' : photo ? 'Change photo' : 'Add photo'}
                        <input
                          type="file"
                          aria-label={`Choose photo for ${holiday.label}`}
                          accept="image/*"
                          disabled={savingHolidays || Boolean(savingHolidayPhoto)}
                          className="sr-only"
                          onChange={event => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = '';
                            if (file) void saveHolidayPhoto(holiday.id, file);
                          }}
                        />
                      </label>
                      {photo && <button type="button" aria-label={`Remove photo for ${holiday.label}`} disabled={Boolean(savingHolidayPhoto) || savingHolidays} onClick={() => void saveHolidayPhoto(holiday.id)} className="min-h-9 px-1 text-xs text-ink-muted hover:text-negative">Remove</button>}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
