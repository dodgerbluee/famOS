import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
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
import { HorizonIcon, HorizonWeatherIcon } from './HorizonIcon';
import { useAuth } from '../../contexts/AuthContext';
import { eventSpansDate } from '../../lib/calendar';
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
        <div className="horizon-event-stream">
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

export function HorizonWeek({ startDate, events }: { startDate: Date; events: CalendarEvent[] }) {
  const timezone = useTimezone();
  const days = useMemo(() => Array.from({ length: 7 }, (_, index) => addDaysInTimezone(startDate, index, timezone)), [startDate, timezone]);
  return (
    <div className="horizon-week-grid">
      {days.map((day, index) => {
        const dayEvents = events
          .filter((event) => eventSpansDate(event, getDateKey(day, timezone), timezone))
          .sort((a, b) => a.startAt.localeCompare(b.startAt));
        const color = dayEvents[0]?.sourceColor || ['#59d8ff', '#62e2ac', '#ffd166', '#ff72b9', '#9a7dff', '#ff956e', '#72d7c5'][index];
        return (
          <div key={getDateKey(day, timezone)} className="horizon-week-day" style={{ '--event-color': color } as CSSProperties}>
            <header><b>{formatDate(day, timezone, { weekday: 'short' })}</b><strong>{dayEvents.length || '—'}</strong></header>
            {dayEvents.slice(0, 2).map((event) => <p key={event.id}><span>{event.title}</span><time>{event.allDay ? 'All day' : formatTime(event.startAt, timezone)}</time></p>)}
            {dayEvents.length > 2 && <small>+{dayEvents.length - 2} more</small>}
            {dayEvents.length === 0 && <i>Open</i>}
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

function ParentTasks({ member, today }: { member: FamilyMember; today: string }) {
  const timezone = useTimezone();
  const location = useLocation();
  const path = memberTasksPath(member.id);
  const { data, error } = useQuery<VikunjaTaskSimple[]>(path, () => api.get(path), {
    enabled: location.pathname === '/' && Boolean(member.vikunjaProjectId),
    refetchInterval: 60_000,
  });
  const recurring = (data ?? [])
    .filter((task) => task.recurring && !task.done)
    .map((task) => {
      const due = task.dueDate ? new Date(task.dueDate) : null;
      return { task, due: due && Number.isFinite(due.getTime()) ? due : null };
    })
    .sort((a, b) => (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity) || a.task.title.localeCompare(b.task.title));
  const status = !member.vikunjaProjectId ? 'No task project'
    : error ? 'Could not load tasks'
    : !data ? 'Loading tasks…' : 'No recurring tasks';

  return (
    <Link to={`/tasks?memberId=${encodeURIComponent(member.id)}`} className="horizon-person horizon-parent" style={{ '--person-color': member.color || '#8170ff' } as CSSProperties}>
      <div className="horizon-parent-name"><MemberAvatar member={member} /><b>{member.name}</b></div>
      {recurring.length ? (
        <ul>
          {recurring.slice(0, 2).map(({ task, due }) => {
            const dueKey = due ? getDateKey(due, timezone) : '';
            const dueLabel = !due ? 'No date' : dueKey < today ? 'Overdue' : dueKey === today ? 'Today' : formatDate(due, timezone, { month: 'short', day: 'numeric' });
            return <li key={task.id}><span title={task.title}>{task.title}</span><small data-overdue={Boolean(dueKey && dueKey < today)}>{dueLabel}</small></li>;
          })}
          {recurring.length > 2 && <li><small>+{recurring.length - 2} more</small></li>}
        </ul>
      ) : <p className="horizon-inline-empty">{status}</p>}
    </Link>
  );
}

export function FamilyProgressWidget({ members, templates, today }: { members: FamilyMember[]; templates: ChoreTemplate[]; today: string }) {
  const { hasPermission } = useAuth();
  const kids = members.filter((member) => member.role === 'kid');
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
          <h3>Parents <span>· Recurring tasks</span></h3>
          <div className="horizon-people horizon-people--two">
            {parents.map((member) => <ParentTasks key={member.id} member={member} today={today} />)}
            {!parents.length && <p className="horizon-inline-empty">No parents in this family.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function HorizonCountdowns({ items }: { items: Countdown[] }) {
  const navigate = useNavigate();
  if (items.length === 0) return <button onClick={() => navigate('/countdowns')} className="horizon-empty-state w-full text-left"><span className="horizon-empty-icon"><HorizonIcon name="milestone" /></span><div><b>No countdowns yet</b><p>Birthdays, anniversaries, and selected events will appear here.</p></div></button>;
  return (
    <button onClick={() => navigate('/countdowns')} className="horizon-countdowns">
      {items.slice(0, 2).map((item) => (
        <span key={item.id}>
          <HorizonIcon name={item.category === 'birthday' || item.category === 'anniversary' || item.category === 'calendar' ? item.category : 'milestone'} />
          <strong>{item.daysAway}<small>{item.daysAway === 1 ? ' day' : ' days'}</small></strong>
          <span title={item.title}>{item.title}</span>
        </span>
      ))}
    </button>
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
      <div className="horizon-timer-heading">
        <h2>Timers</h2>
        <div className="horizon-timer-actions">
          {hasPermission('countdowns.manage') && <button onClick={createTimer}>+ Timer</button>}
          <button onClick={toggleCollapsed}>{collapsed ? 'Expand' : 'Collapse'}</button>
        </div>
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
