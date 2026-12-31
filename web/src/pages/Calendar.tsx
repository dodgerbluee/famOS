import { LoadError } from '../components/ui/States';
import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { getCalendarEventDateKey } from '../lib/calendar';
import { api, type CalendarEvent, type CalendarSource } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';
import { DayView } from '../components/calendar/DayView';
import { WeekView } from '../components/calendar/WeekView';
import { MonthView } from '../components/calendar/MonthView';
import { MonthAgendaView } from '../components/calendar/MonthAgendaView';
import { AddEventForm } from '../components/calendar/AddEventForm';
import { EventDetail } from '../components/calendar/EventDetail';
import { useCalendarEvents } from '../lib/calendarQuery';
import { invalidateQueriesWithPrefix, useQuery } from '../lib/query';
import { useToday } from '../hooks/useToday';
import { useContainerWidth } from '../hooks/useContainerWidth';
import { useWallRest } from '../lib/wallRest';
import { addDaysInTimezone, addMonthsInTimezone, fromDateKey, endOfDayInTimezone, endOfMonthInTimezone, endOfWeekInTimezone, formatDate, getDateKey, startOfDayInTimezone, startOfMonthInTimezone, startOfWeekInTimezone, todayInTimezone, useTimezone } from '../lib/timezone';

type ViewMode = 'day' | 'week' | 'month';

const EMPTY_EVENTS: CalendarEvent[] = [];

interface SyncResult {
  sourceName: string;
  error?: string;
}

function viewRange(currentDate: Date, viewMode: ViewMode, timezone: string) {
  if (viewMode === 'day') {
    return {
      start: startOfDayInTimezone(currentDate, timezone),
      end: endOfDayInTimezone(currentDate, timezone),
    };
  }
  if (viewMode === 'week') {
    return {
      start: startOfWeekInTimezone(currentDate, timezone),
      end: endOfWeekInTimezone(currentDate, timezone),
    };
  }
  return {
    // The month is drawn in whole weeks, with the days around it.
    start: startOfWeekInTimezone(startOfMonthInTimezone(currentDate, timezone), timezone),
    end: endOfWeekInTimezone(endOfMonthInTimezone(currentDate, timezone), timezone),
  };
}

export function Calendar() {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('calendar.edit');
  const [hiddenSources, setHiddenSources] = useState<string[]>([]);
  const [manualView, setManualView] = useState<ViewMode | null>(null);
  const [currentDate, setCurrentDate] = useState(() => new Date());
  useWallRest(() => { setCurrentDate(new Date()); setManualView(null); });
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState('');
  const [adding, setAdding] = useState(false);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const timezone = useTimezone();
  const today = useToday();
  const [followed, setFollowed] = useState(today);
  if (today !== followed) {
    // Someone who looked at another day keeps it.
    if (getDateKey(currentDate, timezone) === followed) setCurrentDate(fromDateKey(today, timezone));
    setFollowed(today);
  }
  const { ref: containerRef, width: containerWidth } = useContainerWidth<HTMLDivElement>();
  const automaticView: ViewMode = containerWidth === 0 ? 'month' : containerWidth < 720 ? 'day' : containerWidth < 1100 ? 'week' : 'month';
  const viewMode = manualView ?? automaticView;
  const compactWeek = containerWidth > 0 && containerWidth < 760;
  const stackedToolbar = containerWidth > 0 && containerWidth < 640;
  const agendaMonth = containerWidth > 0 && containerWidth < 720;

  const range = useMemo(() => viewRange(currentDate, viewMode, timezone), [currentDate, viewMode, timezone]);
  const weekStart = useMemo(() => startOfWeekInTimezone(currentDate, timezone), [currentDate, timezone]);
  const { data, loading, error, refetch } = useCalendarEvents(range.start, range.end);
  const events = useMemo(() => (data ?? EMPTY_EVENTS).filter(event => !hiddenSources.includes(event.sourceId)), [data, hiddenSources]);
  const { data: sources = [], refetch: refetchSources } = useQuery<CalendarSource[]>(
    '/api/calendar/sources',
    () => api.get<CalendarSource[]>('/api/calendar/sources'),
    { staleTime: 60_000 },
  );

  const refreshEvents = () => {
    invalidateQueriesWithPrefix('/api/calendar/events');
    invalidateQueriesWithPrefix('/api/dashboard');
  };

  useWebSocket((msg) => {
    if (msg.type === 'calendar_synced') {
      refetchSources();
      const payload = msg.payload as { results?: SyncResult[] } | undefined;
      if (payload?.results) {
        setSyncing(false);
        const errors = payload.results.filter(result => result.error)
          .map(result => `${result.sourceName}: ${result.error}`).join(' · ');
        setSyncError(errors);
        if (errors) setTimeout(() => setSyncError(''), 6000);
      }
    }
  });

  // The answer can be lost with the connection.
  useEffect(() => {
    if (!syncing) return;
    const timer = window.setTimeout(() => setSyncing(false), 90_000);
    return () => window.clearTimeout(timer);
  }, [syncing]);

  const handleSync = async () => {
    setSyncing(true);
    setSyncError('');
    try {
      await api.post('/api/calendar/sync', {});
    } catch {
      setSyncing(false);
      setSyncError('Failed to start calendar sync');
      setTimeout(() => setSyncError(''), 6000);
    }
  };

  const navigate = (dir: -1 | 1) => {
    setCurrentDate(date => viewMode === 'month'
      ? addMonthsInTimezone(startOfMonthInTimezone(date, timezone), dir, timezone)
      : addDaysInTimezone(date, dir * (viewMode === 'week' ? 7 : 1), timezone));
  };

  const heading = (() => {
    if (viewMode === 'day') return formatDate(currentDate, timezone, { weekday: 'long', month: 'long', day: 'numeric' });
    if (viewMode === 'week') {
      const start = startOfWeekInTimezone(currentDate, timezone);
      const end = addDaysInTimezone(start, 6, timezone);
      return `${formatDate(start, timezone, { month: 'short', day: 'numeric' })} – ${formatDate(end, timezone, { month: 'short', day: 'numeric' })}`;
    }
    return formatDate(currentDate, timezone, { month: 'long', year: 'numeric' });
  })();

  const showSpinner = loading && events.length === 0;
  const activeSources = sources.filter((source) => source.active);
  const visibleSources = activeSources.filter(source => !hiddenSources.includes(source.id));

  return (
    <div ref={containerRef} className="relative flex h-full min-h-0 flex-col overflow-hidden px-[var(--page-gutter)] pt-1">
      <div className={`relative mb-1.5 flex shrink-0 gap-1.5 ${stackedToolbar ? 'flex-col' : 'items-center justify-between'}`}>
        <div className="flex min-w-0 items-center gap-3">
          <h1 className={`min-w-0 text-lg leading-tight font-bold tracking-tight text-ink sm:text-2xl ${viewMode === 'month' ? 'calendar-month-heading shrink-0' : ''}`}>
            {heading}
          </h1>
          <div className="flex shrink-0 items-center rounded-xl border border-border-subtle bg-panel-raised/70">
            <button type="button" onClick={() => navigate(-1)} aria-label={`Previous ${viewMode}`} className="grid size-11 place-items-center text-xl text-ink-muted hover:text-ink">‹</button>
            <button type="button" onClick={() => setCurrentDate(todayInTimezone(timezone))} className="min-h-11 px-2.5 text-sm text-brand-soft hover:text-ink">Today</button>
            <button type="button" onClick={() => navigate(1)} aria-label={`Next ${viewMode}`} className="grid size-11 place-items-center text-xl text-ink-muted hover:text-ink">›</button>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-1 sm:gap-2">
          <div className="flex rounded-xl border border-border-subtle bg-panel-raised/70 backdrop-blur">
            {(['day', 'week', 'month'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setManualView(mode)}
                aria-pressed={viewMode === mode}
                className={`min-h-11 rounded-lg px-2.5 text-sm font-semibold capitalize sm:px-3 transition-all ${
                  viewMode === mode
                    ? 'bg-brand-strong text-white shadow-md shadow-brand/20'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>

          {activeSources.length > 0 && (
            <details className="relative z-30">
              <summary className="flex h-11 cursor-pointer list-none items-center gap-1.5 rounded-xl border border-border-subtle bg-panel-raised/70 px-2 text-xs text-ink">
                Showing <span className="text-ink-muted">{visibleSources.length === activeSources.length ? 'all' : `${visibleSources.length}/${activeSources.length}`}</span>
              </summary>
              <fieldset className="absolute left-0 top-full mt-1 max-h-56 w-48 overflow-auto rounded-xl border border-border bg-panel-raised p-1.5 shadow-xl sm:right-0 sm:left-auto">
                <legend className="sr-only">Visible calendars</legend>
                {activeSources.map(source => (
                  <label key={source.id} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg p-2 text-sm hover:bg-panel-hover">
                    <input
                      type="checkbox"
                      className="accent-brand"
                      checked={!hiddenSources.includes(source.id)}
                      onChange={({ target }) => setHiddenSources(hidden => target.checked
                        ? hidden.filter(id => id !== source.id)
                        : [...hidden, source.id])}
                    />
                    <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: source.color || '#7c83ff' }} />
                    {source.name}
                  </label>
                ))}
              </fieldset>
            </details>
          )}

          {canEdit && (
            <>
              <button
                onClick={handleSync}
                disabled={syncing}
                aria-label="Sync calendars"
                className="flex size-11 items-center justify-center rounded-xl border border-transparent text-ink-muted transition-colors hover:border-border-subtle hover:bg-panel-raised hover:text-ink disabled:opacity-40"
                title="Sync calendars"
              >
                <svg className={syncing ? 'animate-spin' : ''} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" />
                  <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                </svg>
              </button>

              <button
                aria-label="Add event"
                onClick={() => { setSelectedEvent(null); setAdding(true); }}
                className="flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl bg-brand-strong px-3 text-sm font-semibold text-white shadow-lg shadow-brand/20 transition-all hover:bg-brand-strong hover:shadow-brand/30 active:scale-[0.97]"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></svg>
                <span className="hidden md:inline">Event</span>
              </button>
            </>
          )}
        </div>
      </div>

      {syncError && <p role="status" className="mb-1 shrink-0 text-xs text-ink-muted">{syncError}</p>}

      {error && <div className="mb-1.5 shrink-0"><LoadError what="the calendar" shown={data !== undefined} onRetry={refetch} /></div>}

      {/* Add event form */}
      {adding && (
        <AddEventForm
          defaultDate={currentDate}
          sources={sources}
          onCreated={(event) => {
            setAdding(false);
            setCurrentDate(fromDateKey(getCalendarEventDateKey(event, timezone), timezone));
            setHiddenSources(hidden => hidden.filter(id => id !== event.sourceId));
            refreshEvents();
          }}
          onCancel={() => setAdding(false)}
        />
      )}

      {/* Calendar view */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-panel p-1">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-brand-soft/40 to-transparent" />
        {showSpinner ? (
          <div className="flex-1 flex items-center justify-center">
            <div className="w-8 h-8 border-2 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        ) : (
          <>
            {viewMode === 'day' && (
              <div className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">
                <DayView
                  date={currentDate}
                  events={events}
                  showHeader={false}
                  narrow
                  onDateChange={setCurrentDate}
                  onEventSelect={setSelectedEvent}
                />
              </div>
            )}
            {viewMode === 'week' && (
              <WeekView
                startDate={weekStart}
                events={events}
                onDateChange={setCurrentDate}
                onEventSelect={setSelectedEvent}
                showHeader={false}
                compact={compactWeek}
                autoScrollRelevant
                fill
              />
            )}
            {viewMode === 'month' && agendaMonth && (
              <MonthAgendaView
                date={currentDate}
                events={events}
                autoScrollRelevant
                onDaySelect={(date) => { setCurrentDate(date); setManualView('day'); }}
                onEventSelect={setSelectedEvent}
              />
            )}
            {viewMode === 'month' && !agendaMonth && (
              <MonthView
                date={currentDate}
                events={events}
                onDateChange={setCurrentDate}
                onDaySelect={(d) => {
                  setCurrentDate(d);
                  setManualView('day');
                }}
                onEventSelect={setSelectedEvent}
                showHeader={false}
              />
            )}
          </>
        )}
      </div>

      {/* Event detail modal */}
      {selectedEvent && (
        <EventDetail
          event={selectedEvent}
          onClose={() => setSelectedEvent(null)}
          onUpdated={refreshEvents}
        />
      )}
    </div>
  );
}
