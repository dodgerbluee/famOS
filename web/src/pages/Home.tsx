import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChristmasHome } from '../components/christmas/ChristmasHome';
import { christmasDay } from '../components/christmas/dates';
import { artURL, type ChristmasArt } from '../components/christmas/season';
import { Link, useNavigate } from 'react-router-dom';
import { api, type AccountWithMember, type CalendarEvent, type CountdownPayload, type DashboardPayload } from '../api/client';
import { HorizonCelebrations } from '../components/dashboard/HorizonCelebrations';
import { HorizonIcon } from '../components/dashboard/HorizonIcon';
import { DailyBriefingCard } from '../components/ai/DailyBriefing';
import { FamilyProgressWidget, HorizonCountdowns, HorizonDay, HorizonTimers, HorizonWeather, HorizonWeek } from '../components/dashboard/HorizonWidgets';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useWebSocket } from '../hooks/useWebSocket';
import { eventSpansDate } from '../lib/calendar';
import { seedDashboardCalendarEvents } from '../lib/calendarQuery';
import { seedDashboard } from '../lib/dashboardSeed';
import { discardQueries, useQuery } from '../lib/query';
import { addDaysInTimezone, formatDate, formatTime, fromDateKey, getDateKey, startOfWeekInTimezone, useTimezone } from '../lib/timezone';

const EMPTY_EVENTS: CalendarEvent[] = [];

export function Home() {
  const { data: dashboard } = useQuery<DashboardPayload>(
    '/api/dashboard',
    () => api.get<DashboardPayload>('/api/dashboard'),
    { staleTime: 10_000 },
  );
  const { data: countdownData, refetch: refreshCountdowns } = useQuery<CountdownPayload>(
    '/api/countdowns',
    () => api.get('/api/countdowns'),
    { staleTime: 10_000, refetchInterval: 300_000 },
  );
  const [liveAccounts, setLiveAccounts] = useState<AccountWithMember[] | null>(null);
  const [now, setNow] = useState(new Date());
  const [dayOffset, setDayOffset] = useState(0);
  const [weekOffset, setWeekOffset] = useState(0);
  const navigate = useNavigate();
  const timezone = useTimezone();

  useEffect(() => {
    if (!dashboard) return;
    seedDashboard(dashboard);
    seedDashboardCalendarEvents(dashboard.events ?? [], timezone);
  }, [dashboard, timezone]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useWebSocket((message) => {
    if (message.type === 'sanders_cash_accounts') setLiveAccounts(message.payload as AccountWithMember[]);
  });

  const todayKey = getDateKey(now, timezone);
  const scene = christmasDay(todayKey);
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
  const events = dashboard?.events ?? EMPTY_EVENTS;
  const accounts = liveAccounts ?? dashboard?.accounts ?? [];
  const dayEvents = useMemo(
    () => events.filter((event) => eventSpansDate(event, getDateKey(viewDay, timezone), timezone)),
    [events, viewDay, timezone],
  );

  if (scene) {
    return <ChristmasHome scene={scene} art={art} now={now} family={dashboard?.settings?.family_name} />;
  }

  if (!dashboard) {
    return <div className="fixed-horizon-home"><HomeSkeleton /></div>;
  }

  return (
    <div className="fixed-horizon-home">
      <section className="fixed-horizon-top">
        <SafeSection><BriefingCard now={now} /></SafeSection>
        <SafeSection><HorizonWeather weather={dashboard.weather} /></SafeSection>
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
        <SafeSection><HorizonDay date={viewDay} events={dayEvents} /></SafeSection>
      </section>

      <section className="fixed-horizon-band fixed-horizon-week-band">
        <BandLabel
          period="week"
          title={weekOffset === 0 ? 'This Week' : formatWeekLabel(viewWeekStart, timezone)}
          onPrevious={() => setWeekOffset((value) => value - 1)}
          onNext={() => setWeekOffset((value) => value + 1)}
          onReset={weekOffset === 0 ? undefined : () => setWeekOffset(0)}
        />
        <SafeSection><HorizonWeek startDate={viewWeekStart} todayKey={todayKey} events={events} /></SafeSection>
      </section>

      <section className="fixed-horizon-lower">
        <div className="fixed-horizon-stream fixed-horizon-family">
          <SafeSection>
            <p className="dashboard-eyebrow">Family progress · today</p>
            <FamilyProgressWidget members={dashboard.family ?? []} templates={dashboard.choreTemplates ?? []} todayKey={todayKey} />
          </SafeSection>
        </div>

        <div className="fixed-horizon-stream fixed-horizon-money">
          <p className="dashboard-eyebrow">Money and milestones</p>
          <div className="fixed-horizon-money-grid">
            <div>
              <div className="fixed-horizon-heading"><h2>Sanders Cash</h2><button onClick={() => navigate('/sanders-cash')}>View all</button></div>
              <CashStream accounts={accounts} onOpen={() => navigate('/sanders-cash')} />
            </div>
            <div>
              <div className="fixed-horizon-heading"><h2>Coming Up</h2><Link to="/countdowns" aria-label="View all countdowns">View All</Link></div>
              <HorizonCountdowns items={upcoming} />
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
    </div>
  );
}

function SafeSection({ children }: { children: ReactNode }) {
  return <ErrorBoundary>{children}</ErrorBoundary>;
}

function BriefingCard({ now }: { now: Date }) {
  const timezone = useTimezone();
  return (
    <div className="briefing-hero">
      <div className="briefing-clock">
        <p className="briefing-date">{formatDate(now, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <p className="briefing-time">{formatTime(now, timezone, { hour: 'numeric', minute: '2-digit', hour12: true })}</p>
      </div>
      <div className="briefing-summary">
        <p className="dashboard-eyebrow"><HorizonIcon name="milestone" /> AI family summary</p>
        <DailyBriefingCard compact />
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
        <span key={account.memberId}><b>{account.memberName}</b><strong>${(account.balance / 100).toFixed(2)}</strong></span>
      ))}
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
