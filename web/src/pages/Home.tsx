import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChristmasHome } from '../components/christmas/ChristmasHome';
import { christmasDay } from '../components/christmas/dates';
import { artURL, type ChristmasArt } from '../components/christmas/season';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, type AccountWithMember, type CalendarEvent, type ChoreTemplate, type CountdownPayload, type DashboardPayload } from '../api/client';
import { HorizonCelebrations } from '../components/dashboard/HorizonCelebrations';
import { HorizonIcon } from '../components/dashboard/HorizonIcon';
import { daySummary } from '../lib/daySummary';
import { DailyBriefingCard } from '../components/ai/DailyBriefing';
import { FamilyProgressWidget, HorizonCountdowns, HorizonDay, HorizonTimers, HorizonWeather, HorizonWeek, type EventsMissing } from '../components/dashboard/HorizonWidgets';
import { EventDetail } from '../components/calendar/EventDetail';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { LoadError } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { useWallRest } from '../lib/wallRest';
import { useNow } from '../hooks/useNow';
import { useWebSocket } from '../hooks/useWebSocket';
import { eventSpansDate } from '../lib/calendar';
import { calendarEventsKey, dashboardCalendarRange, seedDashboardCalendarEvents } from '../lib/calendarQuery';
import { seedDashboard } from '../lib/dashboardSeed';
import { formatMoney } from '../lib/money';
import { discardQueries, invalidateQueriesWithPrefix, useQuery } from '../lib/query';
import { addDaysInTimezone, formatDate, formatTime, fromDateKey, getDateKey, startOfWeekInTimezone, useTimezone } from '../lib/timezone';

const EMPTY_ACCOUNTS: AccountWithMember[] = [];
const EMPTY_EVENTS: CalendarEvent[] = [];

export function Home() {
  const { data: dashboard, error: dashboardError, refetch: reloadDashboard } = useQuery<DashboardPayload>(
    '/api/dashboard',
    () => api.get<DashboardPayload>('/api/dashboard'),
    { staleTime: 10_000, refetchInterval: 300_000 },
  );
  const { data: countdownData, error: countdownError, refetch: refreshCountdowns } = useQuery<CountdownPayload>(
    '/api/countdowns',
    () => api.get('/api/countdowns'),
    { staleTime: 10_000, refetchInterval: 300_000 },
  );
  const { hasPermission, user } = useAuth();
  const [openEvent, setOpenEvent] = useState<CalendarEvent | null>(null);
  const visible = useLocation().pathname === '/';
  const [ticking, setTicking] = useState(false);
  const now = useNow(ticking ? 1_000 : 60_000, visible);
  const currencyName = useCurrencyName();
  const [dayOffset, setDayOffset] = useState(0);
  const [weekOffset, setWeekOffset] = useState(0);
  useWallRest(() => { setDayOffset(0); setWeekOffset(0); });
  const navigate = useNavigate();
  const timezone = useTimezone();

  useEffect(() => {
    if (!dashboard) return;
    seedDashboard(dashboard);
    seedDashboardCalendarEvents(dashboard.events ?? [], timezone);
  }, [dashboard, timezone]);

  const todayKey = getDateKey(now, timezone);
  const scene = dashboard?.settings?.display_christmas === 'off' ? null : christmasDay(todayKey);
  // Only the Christmas countdown shows seconds.
  if (Boolean(scene) !== ticking) setTicking(Boolean(scene));
  const { data: art } = useQuery<ChristmasArt | null>(scene ? artURL : null, () => api.get(artURL));
  useWebSocket(({ type }) => {
    if (type === 'christmas_art_updated') discardQueries(key => key === artURL);
  });
  const previousDay = useRef(todayKey);
  useEffect(() => {
    if (previousDay.current === todayKey) return;
    previousDay.current = todayKey;
    refreshCountdowns();
  }, [todayKey, refreshCountdowns]);

  const today = useMemo(() => fromDateKey(todayKey, timezone), [todayKey, timezone]);
  const countdowns = countdownData?.countdowns ?? [];
  const happeningToday = countdowns.filter((item) => item.eventDate === todayKey);
  const upcoming = countdowns.filter((item) => item.eventDate > todayKey);
  const viewDay = useMemo(() => addDaysInTimezone(today, dayOffset, timezone), [today, dayOffset, timezone]);
  const viewWeekStart = useMemo(
    () => addDaysInTimezone(startOfWeekInTimezone(today, timezone), weekOffset * 7, timezone),
    [today, weekOffset, timezone],
  );
  // The dashboard covers about five weeks. Looking further ahead or back asks for those days.
  const loaded = useMemo(() => dashboardCalendarRange(today, timezone), [today, timezone]);
  const isLoaded = (from: Date, to: Date) => from >= loaded.start && to <= loaded.end;
  const dayAfter = addDaysInTimezone(viewDay, 1, timezone);
  const dayBefore = addDaysInTimezone(viewDay, -1, timezone);
  const weekEnd = addDaysInTimezone(viewWeekStart, 8, timezone);
  const farDay = isLoaded(dayBefore, dayAfter) ? null : calendarEventsKey(dayBefore, dayAfter);
  const farWeek = isLoaded(viewWeekStart, weekEnd) ? null : calendarEventsKey(addDaysInTimezone(viewWeekStart, -1, timezone), weekEnd);
  const { data: farDayEvents, error: farDayError } = useQuery<CalendarEvent[]>(farDay, () => api.get(farDay!));
  const { data: farWeekEvents, error: farWeekError } = useQuery<CalendarEvent[]>(farWeek, () => api.get(farWeek!));
  const loadedEvents = dashboard?.events ?? EMPTY_EVENTS;
  const daySource = farDay ? farDayEvents ?? EMPTY_EVENTS : loadedEvents;
  const weekEvents = farWeek ? farWeekEvents ?? EMPTY_EVENTS : loadedEvents;
  const missing = (far: string | null, events?: CalendarEvent[], error?: unknown): EventsMissing => {
    if (!far) return dashboard?.errors?.events ? 'failed' : undefined;
    return events ? undefined : error ? 'failed' : 'loading';
  };
  // QuerySync keeps these current from live messages; the dashboard refills them.
  const { data: accounts = EMPTY_ACCOUNTS } = useQuery<AccountWithMember[]>(hasPermission('sanders_cash.view') ? '/api/sanders-cash/accounts' : null, () => api.get('/api/sanders-cash/accounts'), { staleTime: 60_000 });
  const dayEvents = useMemo(
    () => daySource.filter((event) => eventSpansDate(event, getDateKey(viewDay, timezone), timezone)),
    [daySource, viewDay, timezone],
  );

  if (scene) {
    return <ChristmasHome scene={scene} art={art} now={now} family={dashboard?.settings?.family_name} />;
  }

  if (!dashboard && dashboardError) {
    return <div className="p-[var(--page-gutter)]"><LoadError what="Home" onRetry={reloadDashboard} /></div>;
  }
  if (!dashboard) {
    return <div className="fixed-horizon-home"><HomeSkeleton /></div>;
  }

  return (
    <div className="fixed-horizon-home">
      <h1 className="sr-only">Home</h1>
      <section className="fixed-horizon-top">
        <SafeSection><BriefingCard now={now} summary={daySummary(loadedEvents, ownChores(dashboard.choreTemplates ?? [], user), todayKey, now, timezone)} /></SafeSection>
        <SafeSection><HorizonWeather weather={dashboard.weather} needsLocation={Boolean(dashboard.errors?.weather?.startsWith('weather is not set up'))} canSetUp={hasPermission('settings.edit')} /></SafeSection>
      </section>

      {happeningToday.length > 0 && <HorizonCelebrations items={happeningToday} />}

      <section className="fixed-horizon-band fixed-horizon-day-band">
        <BandLabel
          period="day"
          eyebrow="Flow of the day"
          title={dayOffset === 0 ? 'Today' : formatDate(viewDay, timezone, { weekday: 'short', month: 'short', day: 'numeric' })}
          onPrevious={() => setDayOffset((value) => value - 1)}
          onNext={() => setDayOffset((value) => value + 1)}
          onReset={dayOffset === 0 ? undefined : () => setDayOffset(0)}
        />
        <SafeSection><HorizonDay date={viewDay} isToday={dayOffset === 0} events={dayEvents} missing={missing(farDay, farDayEvents, farDayError)} onOpen={setOpenEvent} /></SafeSection>
      </section>

      <section className="fixed-horizon-band fixed-horizon-week-band">
        <BandLabel
          period="week"
          title={weekOffset === 0 ? 'This Week' : formatWeekLabel(viewWeekStart, timezone)}
          onPrevious={() => setWeekOffset((value) => value - 1)}
          onNext={() => setWeekOffset((value) => value + 1)}
          onReset={weekOffset === 0 ? undefined : () => setWeekOffset(0)}
        />
        <SafeSection><HorizonWeek startDate={viewWeekStart} todayKey={todayKey} events={weekEvents} missing={missing(farWeek, farWeekEvents, farWeekError)} onOpen={setOpenEvent} onPickDay={(day) => setDayOffset(daysBetween(todayKey, day))} /></SafeSection>
      </section>

      <section className="fixed-horizon-lower">
        <div className="fixed-horizon-stream fixed-horizon-family">
          <SafeSection>
            <p className="dashboard-eyebrow">Family progress · today</p>
            <FamilyProgressWidget members={dashboard.family ?? []} templates={dashboard.choreTemplates ?? []} failed={Boolean(dashboard.errors?.choreTemplates)} todayKey={todayKey} />
          </SafeSection>
        </div>

        <div className="fixed-horizon-stream fixed-horizon-money">
          <p className="dashboard-eyebrow">Money and milestones</p>
          <div className="fixed-horizon-money-grid">
            <div>
              <div className="fixed-horizon-heading"><h2>{currencyName}</h2><button onClick={() => navigate('/sanders-cash')}>View all</button></div>
              <CashStream accounts={accounts} onOpen={() => navigate('/sanders-cash')} />
            </div>
            <div>
              <div className="fixed-horizon-heading"><h2>Coming Up</h2><Link to="/countdowns" aria-label="View all countdowns">View All</Link></div>
              <HorizonCountdowns items={countdownData && upcoming} failed={Boolean(countdownError)} />
            </div>
          </div>
        </div>

        <div className="fixed-horizon-stream fixed-horizon-timer-stream">
          <SafeSection>
            <p className="dashboard-eyebrow">Running now</p>
            <h2>Timers</h2>
            <HorizonTimers />
          </SafeSection>
        </div>
      </section>
      {openEvent && <EventDetail event={openEvent} onClose={() => setOpenEvent(null)} onUpdated={() => { invalidateQueriesWithPrefix('/api/calendar/events'); reloadDashboard(); }} />}
    </div>
  );
}

/** A kid's own Home counts the chores that kid has to do. */
function ownChores(templates: ChoreTemplate[], user: ReturnType<typeof useAuth>['user']) {
  if (user?.role !== 'kid') return templates;
  return templates.map((template) => ({ ...template, tasks: template.tasks?.filter((task) => task.memberId === user.memberId) }));
}

/** Whole days between two YYYY-MM-DD dates. */
function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

function SafeSection({ children }: { children: ReactNode }) {
  return <ErrorBoundary>{children}</ErrorBoundary>;
}

function BriefingCard({ now, summary }: { now: Date; summary: string }) {
  const timezone = useTimezone();
  return (
    <div className="briefing-hero">
      <div className="briefing-clock">
        <p className="briefing-date">{formatDate(now, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <p className="briefing-time">{formatTime(now, timezone, { hour: 'numeric', minute: '2-digit' })}</p>
      </div>
      <div className="briefing-summary">
        <p className="dashboard-eyebrow"><HorizonIcon name="milestone" /> Family summary</p>
        <DailyBriefingCard otherwise={summary} />
      </div>
    </div>
  );
}

function BandLabel({ period, eyebrow, title, onPrevious, onNext, onReset }: {
  period: 'day' | 'week';
  eyebrow?: string;
  title: string;
  onPrevious: () => void;
  onNext: () => void;
  onReset?: () => void;
}) {
  return (
    <div className="fixed-horizon-band-label">
      <div>
        {eyebrow && <p className="dashboard-eyebrow">{eyebrow}</p>}
        <h2 aria-live="polite" data-date-range={period === 'week' && Boolean(onReset)}>{title}</h2>
      </div>
      <div className="horizon-period-nav" role="group" aria-label={`${period === 'day' ? 'Day' : 'Week'} navigation`}>
        <button type="button" onClick={onPrevious} aria-label={`Previous ${period}`}><HorizonIcon name="previous" /></button>
        {onReset && <button type="button" onClick={onReset} aria-label={period === 'day' ? 'Back to today' : 'Back to this week'}>Now</button>}
        <button type="button" onClick={onNext} aria-label={`Next ${period}`}><HorizonIcon name="next" /></button>
      </div>
    </div>
  );
}

function CashStream({ accounts, onOpen }: { accounts: AccountWithMember[]; onOpen: () => void }) {
  if (accounts.length === 0) return <p className="fixed-horizon-empty-copy">No accounts yet</p>;
  return (
    <button className="fixed-horizon-cash" onClick={onOpen}>
      {accounts.slice(0, 4).map((account) => (
        <span key={account.memberId}><b>{account.memberName}</b><strong>{formatMoney(account.balance)}</strong></span>
      ))}
      {accounts.length > 4 && <span><b>+{accounts.length - 4} more</b></span>}
    </button>
  );
}

function HomeSkeleton() {
  return <div className="fixed-horizon-skeleton"><i /><i /><i /><i /><i /></div>;
}

function formatWeekLabel(weekStart: Date, timezone: string) {
  const weekEnd = addDaysInTimezone(weekStart, 6, timezone);
  return `${formatDate(weekStart, timezone, { month: 'short', day: 'numeric' })} – ${formatDate(weekEnd, timezone, { month: 'short', day: 'numeric' })}`;
}
