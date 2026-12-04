import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  api,
  memberTasksPath,
  type CalendarEvent,
  type ChoreTemplate,
  type Countdown,
  type FamilyMember,
  type FamilyTimer,
  type VikunjaTaskSimple,
  type WeatherData,
} from '../../api/client';
import { CountdownEventImage } from '../countdowns/CountdownEventImage';
import { compareCountdownDates, formatCountdownDate } from '../../lib/countdowns';
import { HorizonIcon, HorizonWeatherIcon } from './HorizonIcon';
import { useAuth } from '../../contexts/AuthContext';
import { eventSpansDate } from '../../lib/calendar';
import { isRecurringTaskUpcoming, taskDateKey, taskDeadlineWindow } from '../../lib/taskDates';
import { invalidateQuery, useQuery } from '../../lib/query';
import { addDaysInTimezone, formatDate, formatTime, getDateKey, useTimezone } from '../../lib/timezone';

export function HorizonDay({ date, events }: { date: Date; events: CalendarEvent[] }) {
  const timezone = useTimezone();
  const sorted = useMemo(() => [...events].sort((a, b) => a.startAt.localeCompare(b.startAt)), [events]);
  return (
    <div className="horizon-day h-full min-h-0">
      {sorted.length === 0 ? (
        <div className="horizon-empty-state">
          <span className="horizon-empty-icon"><HorizonIcon name="calendar" /></span>
          <div><b>No events today</b><p>Your day is open. Enjoy the breathing room.</p></div>
        </div>
      ) : (
        <div className="horizon-event-stream" role="region" aria-label="Day events" tabIndex={0}>
          {sorted.map((event) => (
            <button key={event.id} className="horizon-event" style={{ '--event-color': event.sourceColor || '#59d8ff' } as CSSProperties}>
              <time>{event.allDay ? 'All day' : formatTime(event.startAt, timezone)}</time>
              <b>{event.title}</b>
              <small>{event.location || event.sourceCalendarName || formatDate(date, timezone, { weekday: 'long' })}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function HorizonWeek({ startDate, todayKey, events }: { startDate: Date; todayKey: string; events: CalendarEvent[] }) {
  const timezone = useTimezone();
  const weekRef = useRef<HTMLDivElement>(null);
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDaysInTimezone(startDate, index, timezone)), [startDate, timezone]);

  useEffect(() => {
    const week = weekRef.current;
    if (!week) return;
    const mobile = window.matchMedia('(max-width: 47.999rem)');
    const positionWeek = () => {
      const today = mobile.matches ? week.querySelector('[aria-current="date"]') : null;
      week.scrollLeft = today
        ? week.scrollLeft + today.getBoundingClientRect().left - week.getBoundingClientRect().left
        : 0;
    };
    positionWeek();
    mobile.addEventListener('change', positionWeek);
    return () => mobile.removeEventListener('change', positionWeek);
  }, [startDate, todayKey]);

  return (
    <div ref={weekRef} className="horizon-week-grid" role="region" aria-label="Week events" tabIndex={0}>
      {days.map((day, index) => {
        const dayKey = getDateKey(day, timezone);
        const dayEvents = events
          .filter((event) => eventSpansDate(event, dayKey, timezone))
          .sort((a, b) => a.startAt.localeCompare(b.startAt));
        const color = dayEvents[0]?.sourceColor || ['#59d8ff', '#62e2ac', '#ffd166', '#ff72b9', '#9a7dff', '#ff956e', '#72d7c5'][index];
        return (
          <div key={dayKey} className="horizon-week-day" data-past={dayKey < todayKey} aria-current={dayKey === todayKey ? 'date' : undefined} style={{ '--event-color': color } as CSSProperties}>
            <header><b>{formatDate(day, timezone, { weekday: 'short' })}</b></header>
            {dayEvents.length > 0 ? (
              <div className="horizon-week-events" role="region" aria-label={formatDate(day, timezone, { weekday: 'long', month: 'long', day: 'numeric' })} tabIndex={0}>
                {dayEvents.map((event) => <p key={event.id}><span>{event.title}</span><time>{event.allDay ? 'All day' : formatTime(event.startAt, timezone)}</time></p>)}
              </div>
            ) : <i>Open</i>}
          </div>
        );
      })}
    </div>
  );
}

export function HorizonWeather({ weather }: { weather: WeatherData | null | undefined }) {
  const timezone = useTimezone();
  if (!weather) return <div className="horizon-empty-state"><div><b>Weather unavailable</b><p>Waiting for the next update.</p></div></div>;
  return (
    <div className="horizon-weather">
      <div className="horizon-weather-now"><HorizonWeatherIcon condition={weather.condition} /><strong>{Math.round(weather.temperature)}°</strong></div>
      <p className="horizon-weather-details">
        <span className="capitalize">{weather.condition.replaceAll('-', ' ')}</span>
        {Number.isFinite(weather.feelsLike) && <> · feels {Math.round(weather.feelsLike)}°</>}
        {' · '}H {Math.round(weather.high)}° / L {Math.round(weather.low)}°
      </p>
      <div className="horizon-hourly">
        {(weather.hourly ?? []).slice(0, 6).map((hour, index) => (
          <div key={hour.time}><small>{index === 0 ? 'Now' : formatDate(hour.time, timezone, { hour: 'numeric' })}</small><HorizonWeatherIcon condition={hour.condition} /><b>{Math.round(hour.temperature)}°</b></div>
        ))}
      </div>
    </div>
  );
}

function MemberAvatar({ member }: { member: FamilyMember }) {
  return <span className="horizon-person-avatar" aria-hidden="true">{member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.name.slice(0, 1)}</span>;
}

function ParentTasks({ member, todayKey, throughKey }: { member: FamilyMember; todayKey: string; throughKey: string }) {
  const timezone = useTimezone();
  const location = useLocation();
  const path = memberTasksPath(member.id);
  const { data, error } = useQuery<VikunjaTaskSimple[]>(path, () => api.get(path), {
    enabled: location.pathname === '/' && Boolean(member.vikunjaProjectId),
    refetchInterval: 60_000,
  });
  const relevant = (data ?? []).filter((task) => {
    if (task.recurring) return !isRecurringTaskUpcoming(task, todayKey, throughKey, timezone);
    const dueKey = taskDateKey(task.dueDate, timezone);
    return dueKey !== null && dueKey <= throughKey && (!task.done || dueKey >= todayKey);
  });
  const done = relevant.filter((task) => task.done).length;
  const status = !member.vikunjaProjectId ? 'No task project'
    : error ? 'Tasks unavailable'
    : !data ? 'Loading tasks…' : '';

  return (
    <Link to={`/tasks?memberId=${encodeURIComponent(member.id)}`} className="horizon-person" style={{ '--person-color': member.color || '#8170ff' } as CSSProperties}>
      <MemberAvatar member={member} />
      <span><b>{member.name}</b>{status && <small>{status}</small>}</span>
      {(!member.vikunjaProjectId || (data && !error)) && <strong>{done}/{relevant.length}</strong>}
    </Link>
  );
}

export function FamilyProgressWidget({ members, templates, todayKey }: { members: FamilyMember[]; templates: ChoreTemplate[]; todayKey: string }) {
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const throughKey = taskDeadlineWindow(todayKey, timezone);
  const kids = members.filter((member) => member.role === 'kid' && member.choresEnabled !== false);
  const parents = members.filter((member) => member.role === 'admin' || member.role === 'parent');
  return (
    <div className="horizon-family-stack">
      <div className="horizon-family-group">
        <h3>Kids</h3>
        <div className={`horizon-people ${kids.length === 2 ? 'horizon-people--two' : ''}`}>
          {kids.map((member) => {
            const assigned = templates.filter((template) => template.assignedMembers.includes(member.id));
            const done = assigned.filter((template) => template.tasks?.some((task) => task.memberId === member.id && task.done)).length;
            return (
              <Link key={member.id} to="/chores" className="horizon-person" style={{ '--person-color': member.color || '#8170ff' } as CSSProperties}>
                <MemberAvatar member={member} />
                <span><b>{member.name}</b><small>{assigned.length ? `${assigned.length - done} remaining` : 'No chores'}</small></span>
                <strong>{done}/{assigned.length}</strong>
              </Link>
            );
          })}
          {!kids.length && <p className="horizon-inline-empty">No kids in this family.</p>}
        </div>
      </div>
      {hasPermission('tasks.view') && (
        <div className="horizon-family-group">
          <h3>Parents</h3>
          <div className="horizon-people horizon-people--two">
            {parents.map((member) => <ParentTasks key={member.id} member={member} todayKey={todayKey} throughKey={throughKey} />)}
            {!parents.length && <p className="horizon-inline-empty">No parents in this family.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function HorizonCountdowns({ items }: { items: Countdown[] }) {
  const [next, ...later] = [...items].sort(compareCountdownDates).slice(0, 3);
  if (!next) {
    return <Link to="/countdowns" className="horizon-empty-state w-full text-left"><span className="horizon-empty-icon"><HorizonIcon name="milestone" /></span><span><b>No countdowns yet</b><span className="block text-xs text-ink-muted">Birthdays, anniversaries, and selected events will appear here.</span></span></Link>;
  }
  return (
    <div className="horizon-countdowns">
      <div className="horizon-countdown-preview" data-has-timeline={later.length > 0}>
        <Link to="/countdowns" className="horizon-countdown-feature" title={next.title}>
          <span className="horizon-countdown-feature-label">Up Next</span>
          <CountdownEventImage countdown={next} variant="avatar" />
          <span className="horizon-countdown-copy">
            <strong>{next.title}</strong>
            <time dateTime={next.eventDate}>{formatCountdownDate(next.eventDate, true)}</time>
          </span>
          <span className="horizon-countdown-feature-days">
            <strong>{next.daysAway}</strong>
            {next.daysAway === 1 ? 'day' : 'days'} to go
          </span>
        </Link>
        {later.length > 0 && (
          <ol className="horizon-countdown-timeline" aria-label="Upcoming events after the next countdown">
            {later.map(item => (
              <li key={item.id}>
                <Link to="/countdowns" title={item.title}>
                  <CountdownEventImage countdown={item} variant="avatar" />
                  <span className="horizon-countdown-copy">
                    <strong>{item.title}</strong>
                    <time dateTime={item.eventDate}>{formatCountdownDate(item.eventDate, true)}</time>
                  </span>
                  <span className="horizon-countdown-timeline-days">{item.daysAway}d</span>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

const TIMER_COLLAPSED_KEY = 'famos.home.timers-collapsed';

export function HorizonTimers() {
  const { hasPermission } = useAuth();
  const { data: timers = [] } = useQuery<FamilyTimer[]>('/api/timers', () => api.get('/api/timers'), { staleTime: 5_000, refetchInterval: 30_000 });
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(TIMER_COLLAPSED_KEY) === 'true');
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, []);
  const toggleCollapsed = () => setCollapsed((current) => {
    localStorage.setItem(TIMER_COLLAPSED_KEY, String(!current));
    return !current;
  });
  const remaining = (timer: FamilyTimer) => timer.status === 'running'
    ? now === null ? timer.remainingSeconds : Math.max(0, Math.ceil((new Date(timer.endsAt).getTime() - now) / 1_000))
    : timer.remainingSeconds;
  const formatRemaining = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;
    return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}` : `${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };
  const createTimer = async () => {
    const title = window.prompt('Timer name');
    if (!title?.trim()) return;
    const rawMinutes = window.prompt('Minutes', '10');
    const minutes = Number(rawMinutes);
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    await api.post('/api/timers', { title: title.trim(), icon: '⏱️', durationSeconds: Math.round(minutes * 60) });
    invalidateQuery('/api/timers');
  };
  const updateTimer = async (timer: FamilyTimer) => {
    await api.put(`/api/timers/${timer.id}`, { action: timer.status === 'paused' ? 'resume' : 'pause' });
    invalidateQuery('/api/timers');
  };
  const deleteTimer = async (id: string) => {
    await api.delete(`/api/timers/${id}`);
    invalidateQuery('/api/timers');
  };
  const next = [...timers].sort((a, b) => remaining(a) - remaining(b))[0];
  return (
    <div className="horizon-timers">
      <div className="horizon-timer-actions">
        {hasPermission('countdowns.manage') && <button onClick={createTimer}>+ Timer</button>}
        <button onClick={toggleCollapsed}>{collapsed ? 'Expand' : 'Collapse'}</button>
      </div>
      {collapsed ? (
        <button className="horizon-timer-collapsed" onClick={toggleCollapsed}><i className={timers.length ? 'is-live' : ''} /><span><b>{timers.length ? `${timers.length} timer${timers.length === 1 ? '' : 's'} running` : 'No active timers'}</b><small>{next?.title ?? 'Tap to expand'}</small></span>{next && <strong>{formatRemaining(remaining(next))}</strong>}</button>
      ) : timers.length ? (
        <div className="horizon-timer-grid">{timers.slice(0, 4).map((timer) => <div key={timer.id} className={`horizon-timer ${timer.status === 'complete' ? 'is-complete' : ''}`}><div><b><HorizonIcon name="timer" />{timer.title}</b><strong>{formatRemaining(remaining(timer))}</strong><small>{timer.status}</small></div>{hasPermission('countdowns.manage') && <span><button onClick={() => updateTimer(timer)} disabled={timer.status === 'complete'} aria-label={timer.status === 'paused' ? `Resume ${timer.title}` : `Pause ${timer.title}`}><HorizonIcon name={timer.status === 'paused' ? 'play' : 'pause'} /></button><button onClick={() => deleteTimer(timer.id)} aria-label={`Remove ${timer.title}`}><HorizonIcon name="close" /></button></span>}</div>)}</div>
      ) : (
        <div className="horizon-empty-timers"><i /><div><b>No active timers</b><p>Start a timer to see it here.</p></div></div>
      )}
    </div>
  );
}
