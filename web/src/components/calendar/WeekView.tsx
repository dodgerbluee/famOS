import { tinted } from '../../lib/tinted';
import { useToday } from '../../hooks/useToday';
import { EventCard } from './EventCard';
import type { CalendarEvent } from '../../api/client';
import { barLabel, eventSpansDate, getCalendarEventDateKey, getEventVisualState, isMultiDayEvent, lastDayKey } from '../../lib/calendar';
import { useScrollToDay } from '../../hooks/useScrollToDay';
import { useRef } from 'react';
import { useNow } from '../../hooks/useNow';
import { addDaysInTimezone, formatDate, formatTime, getDateKey, useTimezone } from '../../lib/timezone';

interface WeekViewProps {
  startDate: Date;
  events: CalendarEvent[];
  onDateChange?: (date: Date) => void;
  onEventSelect?: (event: CalendarEvent) => void;
  referenceTime?: Date;
  showHeader?: boolean;
  autoScrollRelevant?: boolean;
  compact?: boolean;
  /** A day that someone picked, to open at instead of today. */
  focusDay?: string;
  /** Let the view fill its parent and own one scroll region instead of a fixed max height. */
  fill?: boolean;
}

interface EventSegment {
  event: CalendarEvent;
  startCol: number;
  span: number;
  lane: number;
  isStart: boolean;
  isEnd: boolean;
}

function assignLanes(segments: Omit<EventSegment, 'lane'>[]): EventSegment[] {
  const lanes: boolean[][] = [];
  return segments.map((seg) => {
    let lane = 0;
    while (true) {
      if (!lanes[lane]) lanes[lane] = new Array(7).fill(false);
      let fits = true;
      for (let c = seg.startCol; c < seg.startCol + seg.span; c++) {
        if (lanes[lane][c]) { fits = false; break; }
      }
      if (fits) break;
      lane++;
    }
    if (!lanes[lane]) lanes[lane] = new Array(7).fill(false);
    for (let c = seg.startCol; c < seg.startCol + seg.span; c++) {
      lanes[lane][c] = true;
    }
    return { ...seg, lane };
  });
}

export function WeekView({ startDate, events, onDateChange, onEventSelect, referenceTime, showHeader = true, autoScrollRelevant = false, compact = false, focusDay = '', fill = false }: WeekViewProps) {
  const timezone = useTimezone();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const dayRefs = useRef<Array<HTMLDivElement | null>>([]);
  const days = Array.from({ length: 7 }, (_, i) => addDaysInTimezone(startDate, i, timezone));

  const today = useToday();
  const dayKeys = days.map((d) => getDateKey(d, timezone));

  const multiDayEvents = events.filter((ev) => isMultiDayEvent(ev, timezone));
  const singleDayEvents = events.filter((ev) => !isMultiDayEvent(ev, timezone));

  const segments = (() => {
    const raw: Omit<EventSegment, 'lane'>[] = [];
    for (const ev of multiDayEvents) {
      let startCol = -1;
      let endCol = -1;
      for (let col = 0; col < 7; col++) {
        if (eventSpansDate(ev, dayKeys[col], timezone)) {
          if (startCol === -1) startCol = col;
          endCol = col;
        }
      }
      if (startCol === -1) continue;

      const evStartKey = getCalendarEventDateKey(ev, timezone);
      const evEndKey = lastDayKey(ev, timezone);

      raw.push({
        event: ev,
        startCol,
        span: endCol - startCol + 1,
        isStart: dayKeys[startCol] === evStartKey,
        isEnd: dayKeys[endCol] === evEndKey,
      });
    }
    raw.sort((a, b) => a.startCol - b.startCol || b.span - a.span);
    return assignLanes(raw);
  })();

  const laneCount = segments.length > 0 ? Math.max(...segments.map((s) => s.lane)) + 1 : 0;

  const singleEventsByDay = (dayKey: string) =>
    singleDayEvents.filter((ev) => eventSpansDate(ev, dayKey, timezone));

  const compactEventsByDay = (day: Date) => {
    const dayStr = getDateKey(day, timezone);
    return events.filter((ev) => {
      if (!eventSpansDate(ev, dayStr, timezone)) return false;
      if (isMultiDayEvent(ev, timezone)) {
        const evStartKey = getCalendarEventDateKey(ev, timezone);
        if (evStartKey === dayStr) return true;
        if (evStartKey < dayKeys[0]) return dayStr === dayKeys[0];
        return false;
      }
      return true;
    });
  };

  const compactVisibleDays = compact ? days.filter((day) => compactEventsByDay(day).length > 0) : [];

  const openAt = dayKeys.includes(focusDay) ? focusDay : today;
  const targetIndex = compactVisibleDays.findIndex((day) => getDateKey(day, timezone) >= openAt);
  useScrollToDay(scrollRef, dayRefs, autoScrollRelevant ? targetIndex : -1, `${dayKeys[0]} ${openAt}`);

  const prevWeek = () => onDateChange?.(addDaysInTimezone(startDate, -7, timezone));
  const nextWeek = () => onDateChange?.(addDaysInTimezone(startDate, 7, timezone));

  if (compact) {
    return (
      <div className={fill ? 'flex flex-col h-full min-h-0' : ''}>
        {showHeader && (
          <div className="flex items-center justify-between mb-4">
            <button onClick={prevWeek} className="text-ink-muted px-3 py-2 min-h-[48px] min-w-[48px] flex items-center justify-center text-xl">‹</button>
            <p className="text-ink font-semibold">
              {formatDate(startDate, timezone, { month: 'short', day: 'numeric' })}
              {' - '}
              {formatDate(days[6], timezone, { month: 'short', day: 'numeric' })}
            </p>
            <button onClick={nextWeek} className="text-ink-muted px-3 py-2 min-h-[48px] min-w-[48px] flex items-center justify-center text-xl">›</button>
          </div>
        )}
        <div
          ref={scrollRef}
          className={`space-y-2 overflow-y-auto pr-1 ${fill ? 'flex-1 min-h-0' : 'max-h-[22rem]'}`}
        >
          {compactVisibleDays.map((day, index) => {
            const dayEvents = compactEventsByDay(day);
            const isToday = getDateKey(day, timezone) === today;
            return (
              <div ref={(el) => { dayRefs.current[index] = el; }} key={day.toISOString()} className={`rounded-xl border p-2.5 ${isToday ? 'border-brand/40 bg-gradient-to-br from-brand/15 to-brand/5' : 'border-border-subtle bg-panel-raised/70'}`}>
                <div className="mb-2 flex items-center justify-between">
                  <p className={`text-xs font-semibold ${isToday ? 'text-brand-soft' : 'text-ink'}`}>
                    {formatDate(day, timezone, { weekday: 'long', month: 'short', day: 'numeric' })}
                  </p>
                  <span className={`rounded-full px-2 py-0.5 text-2xs font-semibold ${isToday ? 'bg-brand-strong text-on-brand' : 'bg-panel-hover text-ink-muted'}`}>
                    {isToday ? 'Today' : `${dayEvents.length} ${dayEvents.length === 1 ? 'event' : 'events'}`}
                  </span>
                </div>
                <div className="space-y-1">
                  {dayEvents.map((ev) => (
                    <EventCard key={ev.id} event={ev} compact onSelect={onEventSelect} referenceTime={referenceTime} />
                  ))}
                </div>
              </div>
            );
          })}
          {compactVisibleDays.length === 0 && (
            <p className="text-ink-muted text-sm text-center py-6">No events this week</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {showHeader && (
        <div className="flex items-center justify-between mb-3 shrink-0">
          <button onClick={prevWeek} className="w-8 h-8 flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-panel-hover transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <p className="text-ink font-semibold text-sm">
            {formatDate(startDate, timezone, { month: 'short', day: 'numeric' })} – {formatDate(days[6], timezone, { month: 'short', day: 'numeric' })}
          </p>
          <button onClick={nextWeek} className="w-8 h-8 flex items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-panel-hover transition-colors">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
          </button>
        </div>
      )}

      {/* Day column headers */}
      <div className="mb-1 grid shrink-0 grid-cols-7 gap-1">
        {days.map((day, i) => {
          const isToday = dayKeys[i] === today;
          return (
            <div key={i} aria-current={isToday ? 'date' : undefined} className={`flex items-baseline gap-2 px-2.5 py-1`}>
              <p className={`order-1 text-sm font-semibold ${isToday ? 'text-brand-soft' : 'text-ink-muted'}`}>
                {isToday ? 'Today' : formatDate(day, timezone, { weekday: 'short' })}
              </p>
              <span className={`text-3xl font-light leading-tight tracking-tight tabular-nums text-ink xl:text-4xl`}>{formatDate(day, timezone, { day: 'numeric' })}</span>
            </div>
          );
        })}
      </div>

      {/* Multi-day spanning events */}
      {laneCount > 0 && (
        <div className="grid grid-cols-7 gap-x-1 mb-2 shrink-0" style={{ gridTemplateRows: `repeat(${laneCount}, 24px)` }}>
          {segments.map((seg) => (
            <button
              key={seg.event.id}
              onClick={() => onEventSelect?.(seg.event)}
              className="truncate text-2xs px-2 leading-[24px] text-left hover:brightness-125 transition-all font-medium"
              style={{
                gridColumn: `${seg.startCol + 1} / span ${seg.span}`,
                gridRow: seg.lane + 1,
                backgroundColor: `${seg.event.sourceColor || '#6366f1'}25`,
                borderLeft: seg.isStart ? `2px solid ${seg.event.sourceColor || '#6366f1'}` : undefined,
                borderRadius: `${seg.isStart ? '6px' : '0'} ${seg.isEnd ? '6px' : '0'} ${seg.isEnd ? '6px' : '0'} ${seg.isStart ? '6px' : '0'}`,
                color: tinted(seg.event.sourceColor || '#6366f1'),
              }}
            >
              {barLabel(seg.event, seg.isStart, timezone)}
            </button>
          ))}
        </div>
      )}

      {/* Single-day event columns */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto">
        <div className="grid h-full grid-cols-7 gap-1">
          {days.map((_day, i) => {
            const dayEvents = singleEventsByDay(dayKeys[i]);
            const isToday = dayKeys[i] === today;
            return (
              <div
                key={i}
                className={`flex flex-col gap-1 rounded-card border p-1.5 ${isToday ? 'border-brand/45 bg-gradient-to-b from-brand/25 to-brand/[0.05]' : 'border-border-subtle/60 bg-panel/35'}`}
              >
                {dayEvents.map((ev) => (
                  <WeekEventItem key={ev.id} event={ev} onSelect={onEventSelect} referenceTime={referenceTime} timezone={timezone} />
                ))}
                {dayEvents.length === 0 && !segments.some(({ startCol, span }) => i >= startCol && i < startCol + span) && <span className="m-auto text-2xs font-medium text-ink-muted/50">Open</span>}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function WeekEventItem({ event, onSelect, referenceTime, timezone }: {
  event: CalendarEvent;
  onSelect?: (event: CalendarEvent) => void;
  referenceTime?: Date;
  timezone: string;
}) {
  const now = useNow(60_000, !referenceTime);
  const visualState = getEventVisualState(event, referenceTime ?? now);
  const timeLabel = `${visualState === 'highlight' ? 'Now · ' : ''}${event.allDay ? 'All day' : formatTime(event.startAt, timezone)}`;

  return (
    <button
      onClick={() => onSelect?.(event)}
      className={`w-full rounded-xl border border-border-subtle px-2 py-2 text-left shadow-sm transition-all hover:border-border hover:brightness-110 ${onSelect ? 'active:scale-[0.97]' : ''} ${
        visualState === 'muted' ? 'saturate-50' : ''
      } ${visualState === 'highlight' ? 'ring-1 ring-warning/50' : ''}`}
      style={{ background: `linear-gradient(135deg, ${(event.sourceColor || '#6366f1')}22, ${(event.sourceColor || '#6366f1')}0d)` }}
    >
      <div className="flex items-start gap-1">
        <div className="w-0.5 h-3 rounded-full mt-0.5 shrink-0" style={{ backgroundColor: event.sourceColor || '#6366f1' }} />
        <div className="min-w-0 flex-1">
          <p className={`line-clamp-2 break-words text-xs font-medium leading-tight xl:text-sm ${visualState === 'muted' ? 'text-ink-muted' : 'text-ink'}`}>
            {event.title}
          </p>
          <p className="mt-0.5 truncate text-2xs leading-tight text-ink-muted xl:text-xs">{timeLabel}</p>
        </div>
      </div>
    </button>
  );
}
