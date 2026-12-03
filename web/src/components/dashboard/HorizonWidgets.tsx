import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  api,
  CONDITION_ICONS,
  type ActivityDay,
  type CalendarEvent,
  type ChoreTemplate,
  type Countdown,
  type FamilyMember,
  type FamilyTimer,
  type VikunjaStatus,
  type WeatherData,
} from '../../api/client';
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
          <span className="horizon-empty-icon">☀</span>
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
  const icon = CONDITION_ICONS[weather.condition] || '🌤️';
  return (
    <div className="horizon-weather">
      <div className="horizon-weather-now"><span aria-hidden="true">{icon}</span><strong>{Math.round(weather.temperature)}°</strong></div>
      <p className="horizon-weather-details">
        <span className="capitalize">{weather.condition.replaceAll('-', ' ')}</span>
        {Number.isFinite(weather.feelsLike) && <> · feels {Math.round(weather.feelsLike)}°</>}
        {' · '}H {Math.round(weather.high)}° / L {Math.round(weather.low)}°
      </p>
      <div className="horizon-hourly">
        {(weather.hourly ?? []).slice(0, 6).map((hour, index) => (
          <div key={hour.time}><small>{index === 0 ? 'Now' : formatDate(hour.time, timezone, { hour: 'numeric' })}</small><span>{CONDITION_ICONS[hour.condition] || '🌤️'}</span><b>{Math.round(hour.temperature)}°</b></div>
        ))}
      </div>
    </div>
  );
}

export function FamilyProgressWidget({
  members,
  templates,
  tasks,
}: {
  members: FamilyMember[];
  templates: ChoreTemplate[];
  tasks: VikunjaStatus | null | undefined;
}) {
  const { data: activity = [] } = useQuery<ActivityDay[]>('/api/activity?days=1', () => api.get('/api/activity?days=1'), { staleTime: 30_000 });
  const navigate = useNavigate();
  const kids = members.filter((member) => member.role === 'kid');
  const parents = members.filter((member) => member.role === 'admin' || member.role === 'parent');
  const progressForKid = (member: FamilyMember) => {
    const assigned = templates.filter((template) => template.assignedMembers.includes(member.id));
    return { total: assigned.length, done: assigned.filter((template) => template.tasks?.some((task) => task.memberId === member.id && task.done)).length };
  };
  const progressForParent = (member: FamilyMember) => {
    const today = activity.find((item) => item.memberId === member.id && item.kind === 'task');
    if (today) return { total: today.total, done: today.completed };
    const total = member.vikunjaProjectId ? (tasks?.tasks ?? []).filter((task) => task.projectId === member.vikunjaProjectId).length : 0;
    return { total, done: 0 };
  };
  const group = (label: string, people: FamilyMember[], getProgress: (member: FamilyMember) => { total: number; done: number }, route: string) => (
    <div className="horizon-family-group">
      <h3>{label}</h3>
      <div className={`horizon-people ${people.length === 2 ? 'horizon-people--two' : ''}`}>
        {people.map((member) => {
          const progress = getProgress(member);
          return (
            <button key={member.id} onClick={() => navigate(route)} className="horizon-person" style={{ '--person-color': member.color || '#8170ff' } as CSSProperties}>
              <span className="horizon-person-avatar">{member.avatarUrl ? <img src={member.avatarUrl} alt="" /> : member.name.slice(0, 1)}</span>
              <span><b>{member.name}</b><small>{progress.total === 0 ? 'Nothing assigned' : `${Math.max(0, progress.total - progress.done)} remaining`}</small></span>
              <strong>{progress.done}/{progress.total}</strong>
            </button>
          );
        })}
        {people.length === 0 && <p className="horizon-inline-empty">No family members in this group.</p>}
      </div>
    </div>
  );
  return <div className="horizon-family-stack">{group('Kids', kids, progressForKid, '/chores')}{group('Parents', parents, progressForParent, '/tasks')}</div>;
}

export function HorizonCountdowns({ items }: { items: Countdown[] }) {
  const navigate = useNavigate();
  if (items.length === 0) return <button onClick={() => navigate('/countdowns')} className="horizon-empty-state w-full text-left"><span className="horizon-empty-icon">✨</span><div><b>No countdowns yet</b><p>Birthdays, anniversaries, and selected events will appear here.</p></div></button>;
  return (
    <button onClick={() => navigate('/countdowns')} className="horizon-countdowns">
      {items.slice(0, 3).map((item) => <span key={item.id}><i>{item.icon}</i><strong>{item.daysAway}</strong><small>{item.title}</small></span>)}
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
      <div className="horizon-timer-actions">
        {hasPermission('countdowns.manage') && <button onClick={createTimer}>＋ Timer</button>}
        <button onClick={toggleCollapsed}>{collapsed ? 'Expand' : 'Collapse'}</button>
      </div>
      {collapsed ? (
        <button className="horizon-timer-collapsed" onClick={toggleCollapsed}><i className={timers.length ? 'is-live' : ''} /><span><b>{timers.length ? `${timers.length} timer${timers.length === 1 ? '' : 's'} running` : 'No active timers'}</b><small>{next ? `${next.icon} ${next.title}` : 'Tap to expand'}</small></span>{next && <strong>{formatRemaining(remaining(next))}</strong>}</button>
      ) : timers.length ? (
        <div className="horizon-timer-grid">{timers.slice(0, 4).map((timer) => <div key={timer.id} className={`horizon-timer ${timer.status === 'complete' ? 'is-complete' : ''}`}><div><b>{timer.icon} {timer.title}</b><strong>{formatRemaining(remaining(timer))}</strong><small>{timer.status}</small></div>{hasPermission('countdowns.manage') && <span><button onClick={() => updateTimer(timer)} disabled={timer.status === 'complete'}>{timer.status === 'paused' ? '▶' : 'Ⅱ'}</button><button onClick={() => deleteTimer(timer.id)}>×</button></span>}</div>)}</div>
      ) : (
        <div className="horizon-empty-timers"><i /><div><b>No active timers</b><p>Start one and this stream expands without moving the dashboard.</p></div></div>
      )}
    </div>
  );
}
