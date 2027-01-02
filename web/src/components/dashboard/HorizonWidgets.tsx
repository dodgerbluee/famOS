import { EventScroller } from './EventScroller';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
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
import { useShell } from '../../contexts/ShellContext';
import { eventsOn, eventTimeOn } from '../../lib/calendar';
import { isRecurringTaskUpcoming, taskDateKey } from '../../lib/taskDates';
import { invalidateQuery, useQuery } from '../../lib/query';
import { formatDuration, secondsLeft, isFinished, shownTimers } from '../../lib/timers';
import { getTimers } from '../../lib/timerQuery';
import { asOf, WEATHER_GONE, WEATHER_OLD } from '../../lib/weatherAge';
import { toastError } from '../../lib/toast';
import { useNow } from '../../hooks/useNow';
import { Avatar } from '../ui/Avatar';
import { ChoreRing } from '../chores/ChoreRing';
import { FormDialog } from '../ui/FormDialog';
import { addDaysInTimezone, formatDate, formatTime, getDateKey, useTimezone } from '../../lib/timezone';

/** Why a day has no events to show yet, or nothing when they are known. */
export type EventsMissing = 'loading' | 'failed' | undefined;

export function HorizonDay({ date, now, events, missing, onOpen }: { date: Date; /** Only for today. */ now?: Date; events: CalendarEvent[]; missing?: EventsMissing; onOpen: (event: CalendarEvent) => void }) {
  const timezone = useTimezone();
  const dayKey = getDateKey(date, timezone);
  const sorted = useMemo(() => eventsOn(events, dayKey, timezone), [events, dayKey, timezone]);
  const next = now && sorted.find((event) => !event.allDay && Date.parse(event.startAt) > now.getTime());
  return (
    <div className="horizon-day h-full min-h-0">
      {missing ? (
        <p role="status" className="horizon-inline-empty">{missing === 'failed' ? 'The calendar is unavailable right now.' : 'Loading events…'}</p>
      ) : sorted.length === 0 ? (
        <div className="horizon-empty-state">
          <span className="horizon-empty-icon"><HorizonIcon name="calendar" /></span>
          <div><b>{now ? 'No events today' : `Nothing on ${formatDate(date, timezone, { weekday: 'long' })}`}</b><p>{now ? 'Your day is open. Enjoy the breathing room.' : 'The day is open.'}</p></div>
        </div>
      ) : (
        <EventScroller className="horizon-event-stream" label="Day events" count={sorted.length}>
          {sorted.map((event) => (
            <button key={event.id} type="button" onClick={() => onOpen(event)} className="horizon-event" data-next={event === next} data-over={now && Date.parse(event.endAt) <= now.getTime()} style={{ '--event-color': event.sourceColor || 'var(--color-brand)' } as CSSProperties}>
              <time>{eventTimeOn(event, dayKey, timezone)}</time>
              <span>
                <b>{event.title}</b>
                {(event.location || event.sourceCalendarName) && <small>{event.location || event.sourceCalendarName}</small>}
              </span>
              {event === next && <i>{untilStart(event, now!)}</i>}
            </button>
          ))}
        </EventScroller>
      )}
    </div>
  );
}

/** How long until an event starts, in words short enough for the end of its line. */
function untilStart(event: CalendarEvent, now: Date) {
  const minutes = Math.ceil((Date.parse(event.startAt) - now.getTime()) / 60_000);
  return minutes < 60 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`;
}

export function HorizonWeek({ startDate, todayKey, events, missing, onOpen, onPickDay }: {
  startDate: Date; todayKey: string; events: CalendarEvent[]; missing?: EventsMissing; onOpen: (event: CalendarEvent) => void; onPickDay: (dayKey: string) => void;
}) {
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
      {days.map((day) => {
        const dayKey = getDateKey(day, timezone);
        const dayEvents = eventsOn(events, dayKey, timezone);
        const color = dayEvents[0]?.sourceColor || 'var(--color-border)';
        return (
          <div key={dayKey} className="horizon-week-day" data-past={dayKey < todayKey} aria-current={dayKey === todayKey ? 'date' : undefined} style={{ '--event-color': color } as CSSProperties}>
            <button type="button" className="horizon-week-date" onClick={() => onPickDay(dayKey)}>
              <span className="sr-only">Show {formatDate(day, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}: </span>
              <b>{formatDate(day, timezone, { weekday: 'short' })}</b> {formatDate(day, timezone, { day: 'numeric' })}
            </button>
            {dayEvents.length > 0 ? (
              <EventScroller className="horizon-week-events" label={formatDate(day, timezone, { weekday: 'long', month: 'long', day: 'numeric' })} count={dayEvents.length}>
                {dayEvents.map((event) => <button type="button" key={event.id} className="horizon-week-event" onClick={() => onOpen(event)}><span>{event.title}</span><time>{eventTimeOn(event, dayKey, timezone)}</time></button>)}
              </EventScroller>
            ) : <i>{missing === 'failed' ? 'Unavailable' : missing ? 'Loading…' : 'Open'}</i>}
          </div>
        );
      })}
    </div>
  );
}

export function HorizonWeather({ weather, needsLocation, canSetUp }: { weather: WeatherData | null | undefined; needsLocation: boolean; canSetUp: boolean }) {
  const timezone = useTimezone();
  const now = useNow(60_000);
  const { weatherSlot } = useShell();
  const { age, hours } = asOf(weather, now);
  if (!weather && needsLocation) {
    return <div className="horizon-empty-state"><div><b>Weather is not set up</b><p>{canSetUp ? <Link to="/integrations/weather" className="underline">Add your location in Settings › Integrations</Link> : 'A grown-up can add your location in Settings.'}</p></div></div>;
  }
  if (!weather || age > WEATHER_GONE) return <div className="horizon-empty-state"><div><b>Weather unavailable</b><p>Waiting for the next update.</p></div></div>;
  return (
    <div className="horizon-weather">
      {weatherSlot && createPortal(<Link to="/weather" className="horizon-weather-now"><HorizonWeatherIcon condition={weather.condition} /><strong>{Math.round(weather.temperature)}°</strong><span className="sr-only">Weather</span></Link>, weatherSlot)}
      <p className="horizon-weather-details">
        <span className="capitalize">{weather.condition.replaceAll('-', ' ')}</span>
        {age <= WEATHER_OLD && Number.isFinite(weather.feelsLike) && <> · feels {Math.round(weather.feelsLike)}°</>}
        {' · '}H {Math.round(weather.high)}° / L {Math.round(weather.low)}°
        {age > WEATHER_OLD && <> · as of {formatTime(weather.fetchedAt, timezone)}</>}
      </p>
      <div className="horizon-hourly">
        {hours.slice(0, 6).map((hour, index) => (
          <div key={hour.time}><small>{index === 0 ? 'Now' : formatDate(hour.time, timezone, { hour: 'numeric' })}</small><HorizonWeatherIcon condition={hour.condition} /><b>{Math.round(hour.temperature)}°</b></div>
        ))}
      </div>
    </div>
  );
}

function ParentTasks({ member, todayKey }: { member: FamilyMember; todayKey: string }) {
  const timezone = useTimezone();
  const location = useLocation();
  const path = memberTasksPath(member.id);
  const { data, error } = useQuery<VikunjaTaskSimple[]>(path, () => api.get(path), {
    enabled: location.pathname === '/' && Boolean(member.vikunjaProjectId),
    refetchInterval: 60_000,
  });
  const relevant = (data ?? []).filter((task) => {
    if (task.recurring) return !isRecurringTaskUpcoming(task, todayKey, todayKey, timezone);
    const dueKey = taskDateKey(task.dueDate, timezone);
    return dueKey !== null && dueKey <= todayKey && (!task.done || dueKey >= todayKey);
  });
  const done = relevant.filter((task) => task.done).length;
  const status = !member.vikunjaProjectId ? 'No task list'
    : error ? 'Tasks unavailable'
    : !data ? 'Loading tasks…' : '';

  return (
    <Link to={`/tasks?memberId=${encodeURIComponent(member.id)}`} className="horizon-person">
      <Avatar name={member.name} color={member.color} photo={member.avatarUrl} size={34} />
      <span><b>{member.name}</b>{status && <small>{status}</small>}</span>
      {(!member.vikunjaProjectId || (data && !error)) && <strong>{relevant.length ? `${done}/${relevant.length}` : '–'}</strong>}
    </Link>
  );
}

export function FamilyProgressWidget({ members, templates, failed = false, todayKey }: { members: FamilyMember[]; templates: ChoreTemplate[]; failed?: boolean; todayKey: string }) {
  const { hasPermission } = useAuth();
  const kids = members.filter((member) => member.role === 'kid' && member.choresEnabled !== false);
  const parents = members.filter((member) => member.role === 'admin' || member.role === 'parent');
  return (
    <div className="horizon-family-stack">
      <div className="horizon-family-group">
        <h2>Kids{failed && ' · chores unavailable'}</h2>
        <div className="horizon-people horizon-people--rings">
          {kids.map((member) => {
            const assigned = templates.filter((template) => template.assignedMembers.includes(member.id));
            const done = assigned.filter((template) => template.tasks?.some((task) => task.memberId === member.id && task.done)).length;
            return (
              <Link key={member.id} to="/chores" className="horizon-person horizon-person--ring">
                <ChoreRing name={member.name} color={member.color} photo={member.avatarUrl} done={done} total={assigned.length} />
                <b>{member.name}</b>
                <small data-complete={assigned.length > 0 && done === assigned.length}>{!assigned.length ? (failed ? '' : 'No chores') : done === assigned.length ? 'All done' : `${assigned.length - done} to go`}</small>
              </Link>
            );
          })}
          {!kids.length && <p className="horizon-inline-empty">No kids in this family.</p>}
        </div>
      </div>
      {hasPermission('tasks.view') && (
        <div className="horizon-family-group">
          <h2>Parents</h2>
          <div className="horizon-people">
            {parents.map((member) => <ParentTasks key={member.id} member={member} todayKey={todayKey} />)}
            {!parents.length && <p className="horizon-inline-empty">No parents in this family.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

export function HorizonCountdowns({ items, failed = false }: { items: Countdown[] | undefined; failed?: boolean }) {
  if (!items) return <p className="horizon-inline-empty">{failed ? 'Countdowns are unavailable right now.' : 'Loading countdowns…'}</p>;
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
  const canManage = hasPermission('countdowns.manage');
  const { pathname } = useLocation();
  const timezone = useTimezone();
  const { data: allTimers = [], error } = useQuery<FamilyTimer[]>('/api/timers', getTimers, { staleTime: 5_000, refetchInterval: 30_000 });
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(TIMER_COLLAPSED_KEY) === 'true');
  const [adding, setAdding] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const running = allTimers.some((timer) => timer.status === 'running');
  const now = useNow(1_000, running && pathname === '/').getTime();
  const toggleCollapsed = () => {
    localStorage.setItem(TIMER_COLLAPSED_KEY, String(!collapsed));
    setCollapsed(!collapsed);
  };
  const change = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (err) {
      toastError(err, 'Could not change this timer.');
    }
    invalidateQuery('/api/timers');
  };
  const timers = shownTimers(allTimers, now);
  const shown = showAll || timers.length <= 4 ? timers : timers.slice(0, 3);
  const next = timers.find((timer) => !isFinished(timer, now));
  return (
    <div className="horizon-timers">
      <div className="fixed-horizon-heading">
        <h2>Timers</h2>
        {canManage && <button type="button" onClick={() => setAdding(true)}>+ Timer</button>}
        <button type="button" aria-expanded={!collapsed} onClick={toggleCollapsed}>{collapsed ? 'Expand' : 'Collapse'}</button>
      </div>
      {error && !timers.length ? <p className="horizon-inline-empty">Timers are unavailable right now.</p> : collapsed ? (
        <button className="horizon-timer-collapsed" onClick={toggleCollapsed}><i className={timers.length ? 'is-live' : ''} /><span><b>{timers.length ? `${timers.length} timer${timers.length === 1 ? '' : 's'}` : 'No active timers'}</b><small>{next?.title ?? (timers.length ? 'Done' : 'Tap to expand')}</small></span>{next && <strong>{formatDuration(secondsLeft(next, now))}</strong>}</button>
      ) : timers.length ? (
        <div className={`horizon-timer-grid ${timers.length > 2 ? 'is-compact' : ''}`}>{shown.map((timer) => {
          const left = secondsLeft(timer, now);
          const complete = isFinished(timer, now);
          return (
            <div key={timer.id} className={`horizon-timer ${complete ? 'is-complete' : ''}`}>
              <div><b><HorizonIcon name="timer" />{timer.title}</b><strong>{complete ? 'Done' : formatDuration(left)}</strong><small>{complete ? formatTime(timer.endsAt, timezone) : timer.status}</small></div>
              {canManage && (
                <span>
                  {!complete && <button type="button" onClick={() => change(api.put(`/api/timers/${timer.id}`, { action: timer.status === 'paused' ? 'resume' : 'pause' }))} aria-label={timer.status === 'paused' ? `Resume ${timer.title}` : `Pause ${timer.title}`}><HorizonIcon name={timer.status === 'paused' ? 'play' : 'pause'} /></button>}
                  <button type="button" onClick={() => change(api.delete(`/api/timers/${timer.id}`))} aria-label={`Remove ${timer.title}`}><HorizonIcon name="close" /></button>
                </span>
              )}
            </div>
          );
        })}{timers.length > 4 && <button type="button" className="horizon-timers-rest" onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer' : `+${timers.length - shown.length} more`}</button>}</div>
      ) : (
        <div className="horizon-empty-timers"><i /><div><b>No active timers</b><p>Start a timer to see it here.</p></div></div>
      )}
      {adding && <TimerDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

const TIMER_CHOICES = [1, 3, 5, 10, 15, 20, 30, 45, 60];

function TimerDialog({ onClose }: { onClose: () => void }) {
  const [title, setTitle] = useState('');
  const [minutes, setMinutes] = useState('10');
  const length = Number(minutes);
  const valid = Number.isFinite(length) && length > 0 && length <= 24 * 60;
  const start = async () => {
    await api.post('/api/timers', { title: title.trim() || `${length} minute timer`, icon: '⏱️', durationSeconds: Math.round(length * 60) });
    invalidateQuery('/api/timers');
  };
  return (
    <FormDialog title="New timer" action="Start" canSave={valid} save={start} onClose={onClose}>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="Minutes">
          {TIMER_CHOICES.map((choice) => <button key={choice} type="button" className="hz-button" aria-pressed={length === choice} onClick={() => setMinutes(String(choice))}>{choice} min</button>)}
        </div>
        <div className="grid grid-cols-[1fr_7rem] gap-3">
          <label className="hz-field">Name<input className="hz-input" value={title} maxLength={80} placeholder="Pasta" onChange={(event) => setTitle(event.target.value)} /></label>
          <label className="hz-field">Minutes<input type="number" min="0.5" max="1440" step="any" className="hz-input" value={minutes} onChange={(event) => setMinutes(event.target.value)} /></label>
        </div>
    </FormDialog>
  );
}
