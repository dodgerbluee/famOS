import { Dialog } from '../components/ui/Dialog';
import { useMemo, useState } from 'react';
import { api, type Countdown, type CountdownPayload, type DashboardPayload } from '../api/client';
import { CountdownBannerCard } from '../components/countdowns/CountdownBannerCard';
import { CountdownDialog } from '../components/countdowns/CountdownDialog';
import { CountdownListItem } from '../components/countdowns/CountdownListItem';
import { CountdownViewToggle, type CountdownView } from '../components/countdowns/CountdownViewToggle';
import { compareCountdownDates } from '../lib/countdowns';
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

export function Countdowns() {
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const { data, error } = useQuery<CountdownPayload>('/api/countdowns', () => api.get('/api/countdowns'), { staleTime: 10_000, refetchInterval: 300_000 });
  const { data: dashboard } = useQuery<DashboardPayload>('/api/dashboard', () => api.get('/api/dashboard'), { staleTime: 30_000 });
  const [view, setView] = useState<CountdownView>(savedCountdownView);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Countdown | 'new' | null>(null);
  const [holidayOpen, setHolidayOpen] = useState(false);
  const [savingHolidays, setSavingHolidays] = useState(false);
  const [holidayError, setHolidayError] = useState('');
  const [savingHolidayPhoto, setSavingHolidayPhoto] = useState<string | null>(null);
  const canManage = hasPermission('countdowns.manage');
  const countdowns = data?.countdowns ?? EMPTY_COUNTDOWNS;

  const today = getDateKey(new Date(), timezone);
  const visible = useMemo(() => {
    const term = search.trim().toLowerCase();
    return countdowns.filter((countdown) =>
      countdown.eventDate >= today &&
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

  const openEdit = (countdown: Countdown) => {
    if (!countdown.automatic) setEditing(countdown);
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
        <div className="flex items-center gap-2">{canManage && <button onClick={() => setHolidayOpen(true)} className="min-h-11 rounded-control border border-border bg-panel-raised px-3 text-sm font-semibold text-ink-muted">Holidays</button>}{canManage && <button onClick={() => setEditing('new')} className="min-h-11 rounded-control bg-brand-strong px-4 font-semibold text-white">＋ Countdown</button>}</div>
      </header>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap rounded-control border border-border-subtle bg-panel p-1">
          {filters.map(({ value, label }) => (
            <button key={value} onClick={() => setFilter(value)} aria-pressed={filter === value} className={`min-h-11 rounded-lg px-2.5 text-sm font-semibold ${filter === value ? 'bg-panel-hover text-ink' : 'text-ink-muted'}`}>{label}</button>
          ))}
        </div>
        <input type="search" aria-label="Search countdowns" placeholder="Search countdowns" value={search} onChange={(event) => setSearch(event.target.value)} className="min-h-11 w-full rounded-control border border-border bg-panel px-3 text-ink sm:w-auto" />
      </div>

      {error && <div className="rounded-card border border-negative/30 bg-negative/10 p-5 text-negative">{data ? 'Could not refresh countdowns.' : 'Could not load countdowns.'}</div>}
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

      {editing && (
        <CountdownDialog
          countdown={editing === 'new' ? undefined : editing}
          events={events}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); invalidateQuery('/api/countdowns'); }}
        />
      )}

      {holidayOpen && (
        <Dialog title="Holidays" onClose={() => setHolidayOpen(false)}>
            <p className="mb-3 text-sm text-ink-muted">Choose the holidays you want to count down to. U.S. federal holidays use observed workdays.</p>
            {holidayError && <p role="alert" className="mb-3 text-sm text-negative">{holidayError}</p>}
            <div className="grid gap-1.5 sm:grid-cols-2">
              {(data?.holidayOptions ?? []).map(holiday => {
                const photo = data?.holidayPhotos?.[holiday.id];
                const photoPending = savingHolidayPhoto === holiday.id;
                return (
                  <div key={holiday.id} className="space-y-1 rounded-control border border-border-subtle bg-panel px-3 py-2">
                    <label className="flex min-h-11 items-center gap-2 text-sm">
                      <input type="checkbox" aria-label={holiday.label} disabled={savingHolidays || Boolean(savingHolidayPhoto)} checked={data?.enabledHolidays.includes(holiday.id) ?? false} onChange={() => void toggleHoliday(holiday.id)} className="size-5 shrink-0 accent-brand" />
                      <span aria-hidden="true">{holiday.icon}</span>{holiday.label}
                    </label>
                    <div className="flex flex-wrap items-center gap-x-2">
                      {photo && <img src={photo} alt="" className="h-9 w-12 rounded-md bg-canvas object-contain" />}
                      <label className="inline-flex min-h-11 cursor-pointer items-center rounded-control px-1 text-sm font-semibold text-brand-soft focus-within:ring-2 focus-within:ring-brand">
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
                      {photo && <button type="button" aria-label={`Remove photo for ${holiday.label}`} disabled={Boolean(savingHolidayPhoto) || savingHolidays} onClick={() => void saveHolidayPhoto(holiday.id)} className="min-h-11 px-1 text-sm text-ink-muted hover:text-negative">Remove</button>}
                    </div>
                  </div>
                );
              })}
            </div>
        </Dialog>
      )}
    </div>
  );
}
