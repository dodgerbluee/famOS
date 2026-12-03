import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type AccountWithMember, type CalendarEvent, type CountdownPayload, type DashboardPayload } from '../api/client';
import { HorizonIcon } from '../components/dashboard/HorizonIcon';
import { DailyBriefingCard } from '../components/ai/DailyBriefing';
import { FamilyProgressWidget, HorizonCountdowns, HorizonDay, HorizonTimers, HorizonWeather, HorizonWeek } from '../components/dashboard/HorizonWidgets';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useWebSocket } from '../hooks/useWebSocket';
import { eventSpansDate } from '../lib/calendar';
import { seedDashboardCalendarEvents } from '../lib/calendarQuery';
import { seedDashboard } from '../lib/dashboardSeed';
import { useQuery } from '../lib/query';
import { addDaysInTimezone, formatDate, formatTime, fromDateKey, getDateKey, startOfWeekInTimezone, useTimezone } from '../lib/timezone';

const EMPTY_EVENTS: CalendarEvent[] = [];

export function Home() {
  const { data: dashboard } = useQuery<DashboardPayload>(
    '/api/dashboard',
    () => api.get<DashboardPayload>('/api/dashboard'),
    { staleTime: 10_000 },
  );
  const { data: countdownData } = useQuery<CountdownPayload>(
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

  const today = useMemo(() => fromDateKey(getDateKey(now, timezone), timezone), [now, timezone]);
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

  if (!dashboard) {
    return <div className="fixed-horizon-home"><HomeSkeleton /></div>;
  }

  return (
    <div className="fixed-horizon-home">
      <section className="fixed-horizon-top">
        <SafeSection><BriefingCard now={now} /></SafeSection>
        <SafeSection><HorizonWeather weather={dashboard.weather} /></SafeSection>
      </section>

      <section className="fixed-horizon-schedule">
        <div className="fixed-horizon-band fixed-horizon-day-band">
          <BandLabel
            period="day"
            title={dayOffset === 0 ? 'Today' : formatDate(viewDay, timezone, { weekday: 'short', month: 'short', day: 'numeric' })}
            subtitle={`${dayEvents.length} event${dayEvents.length === 1 ? '' : 's'}`}
            onPrevious={() => setDayOffset((value) => value - 1)}
            onNext={() => setDayOffset((value) => value + 1)}
          />
          <SafeSection><HorizonDay date={viewDay} events={dayEvents} /></SafeSection>
        </div>

        <div className="fixed-horizon-band fixed-horizon-week-band">
          <BandLabel
            period="week"
            title={weekOffset === 0 ? 'This Week' : formatWeekLabel(viewWeekStart, timezone)}
            onPrevious={() => setWeekOffset((value) => value - 1)}
            onNext={() => setWeekOffset((value) => value + 1)}
          />
          <SafeSection><HorizonWeek startDate={viewWeekStart} events={events} /></SafeSection>
        </div>
      </section>

      <section className="fixed-horizon-lower">
        <div className="fixed-horizon-stream fixed-horizon-family">
          <SafeSection>
            <h2>Family progress</h2>
            <FamilyProgressWidget members={dashboard.family ?? []} templates={dashboard.choreTemplates ?? []} today={getDateKey(today, timezone)} />
          </SafeSection>
        </div>

        <div className="fixed-horizon-stream fixed-horizon-money">
          <div className="fixed-horizon-money-grid">
            <div>
              <div className="fixed-horizon-heading"><h2>Sanders Cash</h2><button onClick={() => navigate('/sanders-cash')}>View all</button></div>
              <CashStream accounts={accounts} onOpen={() => navigate('/sanders-cash')} />
            </div>
            <div>
              <div className="fixed-horizon-heading"><h2>Coming up</h2><button onClick={() => navigate('/countdowns')}>View all</button></div>
              <HorizonCountdowns items={countdownData?.countdowns ?? []} />
            </div>
          </div>
        </div>

        <div className="fixed-horizon-stream fixed-horizon-timer-stream">
          <SafeSection>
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
        <p className="briefing-time">{formatTime(now, timezone, { hour: 'numeric', minute: '2-digit' })}</p>
      </div>
      <div className="briefing-summary">
        <p className="dashboard-eyebrow"><HorizonIcon name="milestone" /> AI family summary</p>
        <DailyBriefingCard compact />
      </div>
    </div>
  );
}

function BandLabel({ period, title, subtitle, onPrevious, onNext }: {
  period: 'day' | 'week';
  title: string;
  subtitle?: string;
  onPrevious: () => void;
  onNext: () => void;
}) {
  return (
    <div className="fixed-horizon-band-label">
      <h2>{title}</h2>
      {subtitle && <span>{subtitle}</span>}
      <div>
        <button onClick={onPrevious} aria-label={`Previous ${period}`}><HorizonIcon name="previous" /></button>
        <button onClick={onNext} aria-label={`Next ${period}`}><HorizonIcon name="next" /></button>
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
