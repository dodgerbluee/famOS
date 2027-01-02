import { tinted } from '../../lib/tinted';
import { weekHeights } from '../../lib/weekHeights';
import { useToday } from '../../hooks/useToday';
import { useEffect, useRef, useState } from 'react';
import type { CalendarEvent } from '../../api/client';
import { firstWeekday } from '../../lib/display';
import { barLabel, eventSpansDate, getCalendarEventDateKey, isMultiDayEvent, lastDayKey } from '../../lib/calendar';
import { addMonthsInTimezone, formatDate, formatTime, fromDateKey, getDateParts, useTimezone } from '../../lib/timezone';

interface MonthViewProps {
  date: Date;
  events: CalendarEvent[];
  onDateChange?: (date: Date) => void;
  onDaySelect?: (date: Date) => void;
  onEventSelect?: (event: CalendarEvent) => void;
  showHeader?: boolean;
}

// Pixels, because the heights are counted out. A wall screen's larger rem would not fit.
const LANE = 24;
const ROW = 24;
/** The least a week is given; a short screen scrolls instead. */
const WEEK_MIN = 96;
/** The day number, and the space around the list. */
const DAY_CHROME = 36;
/** Every day has room for this many events, also when the month has to scroll for it. */
const ALWAYS_SHOWN = 4;
const GAP = 4;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "3p" and "3:30p", so the title gets the room. A 24-hour time stays whole. */
function shortTime(time: string) {
  return time.replace(/^(\d+)(?::00|(:\d\d))\s?([AP])M$/i, (_, hour, minutes = '', half) => `${hour}${minutes}${half.toLowerCase()}`);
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

export function MonthView({ date, events, onDateChange, onDaySelect, onEventSelect, showHeader = true }: MonthViewProps) {
  const timezone = useTimezone();
  const { year, month } = getDateParts(date, timezone);
  const monthIndex = month - 1;

  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0, 12));
  const startOffset = (new Date(Date.UTC(year, monthIndex, 1)).getUTCDay() - firstWeekday() + 7) % 7;
  const today = useToday();

  // Whole weeks: the days around the month show their events too.
  const weekCount = Math.ceil((startOffset + lastDay.getUTCDate()) / 7);
  const weeks = Array.from({ length: weekCount }, (_, week) => Array.from({ length: 7 }, (__, column) => (
    new Date(Date.UTC(year, monthIndex, 1 - startOffset + week * 7 + column)).toISOString().slice(0, 10)
  )));

  const multiDay = events.filter((ev) => isMultiDayEvent(ev, timezone));
  const singleDay = events.filter((ev) => !isMultiDayEvent(ev, timezone));

  function getWeekSegments(weekKeys: string[]): EventSegment[] {
    const raw: Omit<EventSegment, 'lane'>[] = [];

    for (const ev of multiDay) {
      let startCol = -1;
      let endCol = -1;
      for (let col = 0; col < 7; col++) {
        if (eventSpansDate(ev, weekKeys[col], timezone)) {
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
        isStart: weekKeys[startCol] === evStartKey,
        isEnd: weekKeys[endCol] === evEndKey,
      });
    }

    raw.sort((a, b) => a.startCol - b.startCol || b.span - a.span);
    return assignLanes(raw);
  }

  const gridRef = useRef<HTMLDivElement>(null);
  const [gridHeight, setGridHeight] = useState(0);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const observer = new ResizeObserver(([entry]) => setGridHeight(entry.contentRect.height));
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  const weekRows = weeks.map((week) => {
    const segments = getWeekSegments(week);
    const laneCount = segments.length > 0 ? Math.max(...segments.map((s) => s.lane)) + 1 : 0;
    const busiest = Math.max(...week.map((day) => singleDay.filter((ev) => eventSpansDate(ev, day, timezone)).length));
    const chrome = laneCount * LANE + DAY_CHROME;
    return { week, segments, laneCount, chrome, least: Math.max(WEEK_MIN, chrome + Math.min(busiest, ALWAYS_SHOWN) * ROW), wanted: chrome + busiest * ROW };
  });
  const heights = weekHeights(gridHeight - GAP * (weeks.length - 1), weekRows);

  const prevMonth = () => onDateChange?.(addMonthsInTimezone(date, -1, timezone));
  const nextMonth = () => onDateChange?.(addMonthsInTimezone(date, 1, timezone));

  return (
    <div className="flex flex-col h-full min-h-0">
      {showHeader && <div className="flex items-center justify-between mb-4 shrink-0">
        <button onClick={prevMonth} aria-label="Previous month" className="text-ink-muted px-3 py-2 min-h-[48px] min-w-[48px] flex items-center justify-center text-xl">‹</button>
        <p className="text-ink font-semibold text-lg truncate px-2">
          {formatDate(date, timezone, { month: 'long', year: 'numeric' })}
        </p>
        <button onClick={nextMonth} aria-label="Next month" className="text-ink-muted px-3 py-2 min-h-[48px] min-w-[48px] flex items-center justify-center text-xl">›</button>
      </div>}

      {/* One scroll region for the grid: it scrolls vertically, and horizontally once
          the canvas is narrower than the 700px minimum so day labels stay readable. */}
      <div className="flex-1 min-h-0 overflow-auto">
        <div className="flex h-full min-w-[700px] flex-col">
          <div className="sticky top-0 z-10 mb-1 grid shrink-0 grid-cols-7 gap-1 rounded-xl border border-border-subtle bg-panel/90 px-1 py-1.5 backdrop-blur">
            {WEEKDAYS.map((_, index) => WEEKDAYS[(index + firstWeekday()) % 7]).map((d) => (
              <div key={d} className="py-1 text-center text-2xs font-bold uppercase tracking-[0.16em] text-ink-muted">{d}</div>
            ))}
          </div>

          <div ref={gridRef} className="grid min-h-0 flex-1 gap-1" style={{ gridTemplateRows: heights.map((height) => `${height}px`).join(' ') }}>
            {weekRows.map(({ week, segments, laneCount, chrome }, weekIdx) => {
            // As many events as fit, so every week of the month stays on screen.
            const room = Math.max(1, Math.floor((heights[weekIdx] - chrome) / ROW));

            return (
              <div key={weekIdx} className="flex min-h-0 flex-col overflow-hidden">
                {laneCount > 0 && (
                  <div className="grid grid-cols-7 gap-x-1 mb-0.5" style={{ gridTemplateRows: `repeat(${laneCount}, ${LANE}px)` }}>
                    {segments.map((seg) => (
                      <button
                        key={`${seg.event.id}-${weekIdx}`}
                        onClick={(e) => { e.stopPropagation(); onEventSelect?.(seg.event); }}
                        className="truncate text-2xs sm:text-xs px-1.5 leading-[24px] text-left hover:brightness-125 transition-all"
                        style={{
                          gridColumn: `${seg.startCol + 1} / span ${seg.span}`,
                          gridRow: seg.lane + 1,
                          backgroundColor: `${seg.event.sourceColor || '#6366f1'}25`,
                          borderLeft: seg.isStart ? `2px solid ${seg.event.sourceColor || '#6366f1'}` : undefined,
                          borderRadius: `${seg.isStart ? '4px' : '0'} ${seg.isEnd ? '4px' : '0'} ${seg.isEnd ? '4px' : '0'} ${seg.isStart ? '4px' : '0'}`,
                          color: tinted(seg.event.sourceColor || '#6366f1'),
                        }}
                      >
                        {barLabel(seg.event, seg.isStart, timezone)}
                      </button>
                    ))}
                  </div>
                )}

                <div className="grid min-h-0 flex-1 grid-cols-7 gap-1">
                  {week.map((dayStr) => {
                    const outside = Number(dayStr.slice(5, 7)) !== month;
                    const daySingleEvents = singleDay.filter((ev) => eventSpansDate(ev, dayStr, timezone));
                    const isToday = dayStr === today;
                    const visible = daySingleEvents.slice(0, room);
                    const overflow = daySingleEvents.length - visible.length;

                    return (
                      <div
                        key={dayStr}
                        data-outside={outside || undefined}
                        onClick={() => onDaySelect?.(fromDateKey(dayStr, timezone))}
                        className={`group flex min-h-0 flex-col rounded-xl border px-1 py-[4px] text-left transition-all ${
                          isToday
                            ? 'border-brand/50 bg-gradient-to-br from-brand/20 to-brand/5 shadow-inner shadow-brand/10'
                            : daySingleEvents.length > 0
                              ? 'border-border-subtle bg-panel-raised/80 hover:border-border'
                              : 'border-border-subtle/70 bg-panel/35 hover:border-border hover:bg-panel-raised/60'
                        } ${outside ? 'border-dashed bg-transparent' : ''}`}
                      >
                        <div className="flex items-center gap-1">
                          <span className={`grid h-[24px] min-w-[24px] place-items-center self-start whitespace-nowrap rounded-full px-1 text-xs font-semibold ${isToday ? 'bg-brand-strong text-on-brand shadow-md shadow-brand/30' : 'text-ink-muted group-hover:text-ink'}`}>
                          {outside && dayStr.endsWith('-01') ? formatDate(`${dayStr}T12:00:00Z`, 'UTC', { month: 'short', day: 'numeric' }) : dayStr.slice(-2).replace(/^0/, '')}
                        </span>
                          {overflow > 0 && (
                            <button type="button" onClick={(event) => { event.stopPropagation(); onDaySelect?.(fromDateKey(dayStr, timezone)); }} className="h-[24px] min-w-0 flex-1 truncate px-1 text-right text-2xs font-semibold text-brand-soft hover:text-ink">
                              +{overflow} more
                            </button>
                          )}
                        </div>
                        <div className="mt-[2px] flex-1">
                          {visible.map((ev) => (
                            <button
                              key={ev.id}
                              onClick={(e) => { e.stopPropagation(); onEventSelect?.(ev); }}
                              className="flex h-[24px] w-full items-center gap-1.5 rounded-md px-1 text-left transition-colors hover:bg-panel-hover"
                            >
                              <div className="h-1.5 w-1.5 flex-shrink-0 rounded-full shadow-[0_0_8px_currentColor]" style={{ backgroundColor: ev.sourceColor || '#6366f1', color: tinted(ev.sourceColor || '#6366f1') }} />
                              <span className="truncate text-sm leading-[24px] text-ink">
                                {!ev.allDay && <span className="text-ink-muted">{shortTime(formatTime(ev.startAt, timezone))} </span>}{ev.title}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
          </div>
        </div>
      </div>
    </div>
  );
}
