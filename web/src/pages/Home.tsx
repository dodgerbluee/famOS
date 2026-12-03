import { useEffect, useState, useCallback, useRef, useMemo, type ReactNode, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useShell } from '../contexts/ShellContext';
import { api, type AccountWithMember, type CalendarEvent, type CountdownPayload, type DashboardPayload, type FamilyNote } from '../api/client';
import { useWebSocket } from '../hooks/useWebSocket';
import { useQuery } from '../lib/query';
import { seedDashboard } from '../lib/dashboardSeed';
import { seedDashboardCalendarEvents, useCalendarEvents } from '../lib/calendarQuery';
import { Leaderboard } from '../components/sanders-cash/Leaderboard';
import { MonthAgendaView } from '../components/calendar/MonthAgendaView';
import { DailyBriefingCard } from '../components/ai/DailyBriefing';
import { GatusWidget } from '../components/integrations/GatusWidget';
import { SeerrWidget } from '../components/integrations/SeerrWidget';
import { DashboardGrid } from '../components/dashboard/DashboardGrid';
import { GridCard } from '../components/dashboard/GridCard';
import { FamilyProgressWidget, HorizonCountdowns, HorizonDay, HorizonTimers, HorizonWeather, HorizonWeek } from '../components/dashboard/HorizonWidgets';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { CARD_ICONS } from '../components/layout/CardIcons';
import {
  type DashboardLayout,
  DEFAULT_GRID_LAYOUT, SIMPLE_KIOSK_LAYOUT, migrateLayout, findEmptySlot,
  CARD_MIN_SIZES, computeMaxRow, resolveRenderMode,
} from '../lib/gridLayout';
import {
  COMPACT_CARD_ORDER, DASHBOARD_PULSE_CLASS, MEDIUM_CARD_LAYOUT, MEDIUM_CARD_ORDER, MEDIUM_GRID_COLS, filterCardOrder,
} from '../lib/responsiveDashboard';
import { useLayoutTier, useElementSize } from '../hooks/useLayoutTier';
import { eventSpansDate } from '../lib/calendar';
import { addDaysInTimezone, addMonthsInTimezone, endOfMonthInTimezone, formatDate, formatTime, fromDateKey, getDateKey, getHour, startOfMonthInTimezone, startOfWeekInTimezone, useTimezone } from '../lib/timezone';

interface CardDef {
  id: string;
  label: string;
}

const CARD_DEFS: CardDef[] = [
  { id: 'briefing', label: 'Briefing' },
  { id: 'day-calendar', label: 'Day' },
  { id: 'week-calendar', label: 'Week' },
  { id: 'month-calendar', label: 'Month' },
  { id: 'chores', label: 'Chores' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'services', label: 'Services' },
  { id: 'media', label: 'Media' },
  { id: 'sanders-cash', label: 'Sanders Cash' },
  { id: 'weather', label: 'Weather' },
  { id: 'notes', label: 'Notes' },
  { id: 'countdowns', label: 'Countdowns' },
  { id: 'timers', label: 'Timers' },
];

const EMPTY_EVENTS: CalendarEvent[] = [];

function layoutFromSettings(settings?: Record<string, string>): DashboardLayout {
  if (!settings?.home_layout) return DEFAULT_GRID_LAYOUT;
  try {
    const parsed = JSON.parse(settings.home_layout);
    const migrated = migrateLayout(parsed);
    if (migrated && migrated.cards.length > 0) {
      const savedIds = new Set(migrated.cards.map((c) => c.id));
      const missing = DEFAULT_GRID_LAYOUT.cards.filter((c) => !savedIds.has(c.id));
      for (const m of missing) {
        const slot = findEmptySlot(migrated.cards, m.colSpan, m.rowSpan);
        migrated.cards.push({ ...m, col: slot.col, row: slot.row });
      }
      // Older saved layouts commonly declare 20 rows. New cards may be placed
      // below that boundary; if totalRows is not expanded with them they render
      // but GridCard rejects every drag/resize as out of bounds.
      migrated.totalRows = Math.max(migrated.totalRows, computeMaxRow(migrated.cards));
      return migrated;
    }
  } catch { /* use default */ }
  return DEFAULT_GRID_LAYOUT;
}

export function Home() {
  const { data: dashboard } = useQuery<DashboardPayload>(
    '/api/dashboard',
    () => api.get<DashboardPayload>('/api/dashboard'),
    { staleTime: 10_000 },
  );
  const [accounts, setAccounts] = useState<AccountWithMember[]>([]);
  const { data: familyNotes = [] } = useQuery<FamilyNote[]>('/api/notes', () => api.get('/api/notes'), { staleTime: 10_000 });
  const { data: countdownData } = useQuery<CountdownPayload>('/api/countdowns', () => api.get('/api/countdowns'), { staleTime: 10_000 });
  const [highlightNow, setHighlightNow] = useState(new Date());
  const [dayOffset, setDayOffset] = useState(0);
  const [weekOffset, setWeekOffset] = useState(0);
  const [monthOffset, setMonthOffset] = useState(0);
  const [layout, setLayout] = useState<DashboardLayout>(DEFAULT_GRID_LAYOUT);
  const { editing, setEditing } = useShell();
  const layoutSnapshotRef = useRef<DashboardLayout | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const gridAreaRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const timezone = useTimezone();

  useEffect(() => {
    if (!dashboard) return;
    seedDashboard(dashboard);
    seedDashboardCalendarEvents(dashboard.events ?? [], timezone);
    setAccounts(dashboard.accounts ?? []);
    setLayout(layoutFromSettings(dashboard.settings));
  }, [dashboard, timezone]);

  const todayKey = getDateKey(highlightNow, timezone);
  const viewDay = useMemo(
    () => addDaysInTimezone(fromDateKey(todayKey, timezone), dayOffset, timezone),
    [todayKey, dayOffset, timezone],
  );
  const viewWeekStart = useMemo(
    () => addDaysInTimezone(startOfWeekInTimezone(fromDateKey(todayKey, timezone), timezone), weekOffset * 7, timezone),
    [todayKey, weekOffset, timezone],
  );
  const viewMonth = useMemo(
    () => addMonthsInTimezone(fromDateKey(todayKey, timezone), monthOffset, timezone),
    [todayKey, monthOffset, timezone],
  );

  const homeRange = useMemo(() => {
    const current = fromDateKey(todayKey, timezone);
    const rangeStart = monthOffset < 0
      ? startOfMonthInTimezone(addMonthsInTimezone(current, monthOffset, timezone), timezone)
      : startOfMonthInTimezone(current, timezone);
    const rangeEnd = monthOffset > 0
      ? endOfMonthInTimezone(addMonthsInTimezone(current, monthOffset, timezone), timezone)
      : endOfMonthInTimezone(current, timezone);
    return {
      start: addDaysInTimezone(rangeStart, -7, timezone),
      end: addDaysInTimezone(rangeEnd, 7, timezone),
    };
  }, [todayKey, monthOffset, timezone]);

  const { data: rangedEvents } = useCalendarEvents(homeRange.start, homeRange.end, { enabled: monthOffset !== 0 });
  const scheduleEvents = monthOffset === 0
    ? (dashboard?.events ?? EMPTY_EVENTS)
    : (rangedEvents ?? dashboard?.events ?? EMPTY_EVENTS);

  const dayEvents = useMemo(
    () => scheduleEvents.filter((event) => eventSpansDate(event, getDateKey(viewDay, timezone), timezone)),
    [scheduleEvents, viewDay, timezone],
  );

  useEffect(() => {
    const timer = setInterval(() => {
      const next = new Date();
      setHighlightNow((prev) => (next.getMinutes() !== prev.getMinutes() ? next : prev));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (editing && !layoutSnapshotRef.current) {
      layoutSnapshotRef.current = JSON.parse(JSON.stringify(layout));
    }
    if (!editing) {
      layoutSnapshotRef.current = null;
    }
  }, [editing, layout]);

  // Tiers come from the width of the home content container, not the viewport,
  // so a rail or a scrollbar changes them the way the space actually does.
  const tier = useLayoutTier(contentRef);
  const { height: gridAreaHeight } = useElementSize(gridAreaRef);
  const isWide = tier === 'wide';
  const editingWide = isWide && editing;
  // A saved `fill` preference renders with scroll row sizing when the dashboard
  // area is too short. This is a render-only fallback; the saved preference and
  // layout are never modified by it.
  const renderMode = resolveRenderMode(layout.mode, gridAreaHeight);
  const effectiveTotalRows = Math.max(layout.totalRows, computeMaxRow(layout.cards));
  const effectiveLayout = useMemo(
    () => effectiveTotalRows === layout.totalRows ? layout : { ...layout, totalRows: effectiveTotalRows },
    [layout, effectiveTotalRows],
  );

  // Leaving wide mode while editing drops the editor. The layout is left
  // exactly as it is: no revert, no extra write.
  useEffect(() => {
    if (!isWide && editing) setEditing(false);
  }, [isWide, editing, setEditing]);

  useWebSocket((msg) => {
    if (msg.type === 'sanders_cash_accounts') setAccounts(msg.payload as AccountWithMember[]);
  });

  const persistTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const persistLayout = useCallback((next: DashboardLayout) => {
    clearTimeout(persistTimer.current);
    persistTimer.current = setTimeout(() => {
      api.put('/api/settings', { home_layout: JSON.stringify(next) }).catch(() => {});
    }, 400);
  }, []);

  const saveLayout = useCallback((next: DashboardLayout) => {
    setLayout(next);
    persistLayout(next);
  }, [persistLayout]);

  const handleMove = useCallback((id: string, col: number, row: number) => {
    setLayout((prev) => {
      const next = { ...prev, cards: prev.cards.map((c) => (c.id === id ? { ...c, col, row } : c)) };
      persistLayout(next);
      return next;
    });
  }, [persistLayout]);

  const handleSwap = useCallback((id: string, col: number, row: number, otherId: string, otherCol: number, otherRow: number) => {
    setLayout((prev) => {
      const next = {
        ...prev,
        cards: prev.cards.map((c) => {
          if (c.id === id) return { ...c, col, row };
          if (c.id === otherId) return { ...c, col: otherCol, row: otherRow };
          return c;
        }),
      };
      persistLayout(next);
      return next;
    });
  }, [persistLayout]);

  const handleResize = useCallback((id: string, colSpan: number, rowSpan: number) => {
    setLayout((prev) => {
      const next = { ...prev, cards: prev.cards.map((c) => (c.id === id ? { ...c, colSpan, rowSpan } : c)) };
      persistLayout(next);
      return next;
    });
  }, [persistLayout]);

  const handleRemove = (id: string) => {
    const next = { ...layout, cards: layout.cards.filter((c) => c.id !== id) };
    saveLayout(next);
  };

  const handleAdd = (id: string) => {
    if (layout.cards.some((c) => c.id === id)) return;
    const def = DEFAULT_GRID_LAYOUT.cards.find((c) => c.id === id);
    const mins = CARD_MIN_SIZES[id] || { minCol: 2, minRow: 1 };
    const colSpan = def?.colSpan ?? mins.minCol;
    const rowSpan = def?.rowSpan ?? mins.minRow;
    const slot = findEmptySlot(layout.cards, colSpan, rowSpan);
    const next = { ...layout, cards: [...layout.cards, { id, col: slot.col, row: slot.row, colSpan, rowSpan }] };
    saveLayout(next);
  };

  const toggleMode = () => {
    saveLayout({ ...layout, mode: layout.mode === 'fill' ? 'scroll' : 'fill' });
  };

  const applySimpleKiosk = () => {
    saveLayout(JSON.parse(JSON.stringify(SIMPLE_KIOSK_LAYOUT)));
  };

  const cancelEditing = () => {
    if (layoutSnapshotRef.current) {
      setLayout(layoutSnapshotRef.current);
      persistLayout(layoutSnapshotRef.current);
    }
    setEditing(false);
  };

  const serviceStatus = dashboard?.gatus ?? { failing: 0, unstable: 0 };
  const mediaPending = dashboard?.seerr?.pending ?? 0;

  const renderCard = (cardId: string): ReactNode => {
    switch (cardId) {
      case 'briefing':
        return <BriefingCard />;

      case 'day-calendar':
        return (
          <>
            <div className="flex items-center justify-between mb-3 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <NavArrow direction="left" onClick={() => setDayOffset((o) => o - 1)} />
                <h2 className="text-lg font-semibold text-text-bright truncate">
                  {dayOffset === 0 ? 'Today' : formatDate(viewDay, timezone, { weekday: 'short', month: 'short', day: 'numeric' })}
                </h2>
                <NavArrow direction="right" onClick={() => setDayOffset((o) => o + 1)} />
              </div>
              <button onClick={() => navigate('/calendar')} className="text-primary-light text-sm font-medium shrink-0">View All →</button>
            </div>
            <HorizonDay date={viewDay} events={dayEvents} />
          </>
        );

      case 'week-calendar':
        return (
          <>
            <div className="flex items-center justify-between mb-3 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <NavArrow direction="left" onClick={() => setWeekOffset((o) => o - 1)} />
                <h2 className="text-lg font-semibold text-text-bright truncate">
                  {weekOffset === 0 ? 'This Week' : formatWeekLabel(viewWeekStart, timezone)}
                </h2>
                <NavArrow direction="right" onClick={() => setWeekOffset((o) => o + 1)} />
              </div>
              <button onClick={() => navigate('/calendar')} className="text-primary-light text-sm font-medium shrink-0">View All →</button>
            </div>
            <HorizonWeek startDate={viewWeekStart} events={scheduleEvents} />
          </>
        );

      case 'month-calendar':
        return (
          <div className="flex flex-col h-full">
            <div className="flex items-center justify-between mb-3 shrink-0 gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <NavArrow direction="left" onClick={() => setMonthOffset((o) => o - 1)} />
                <h2 className="text-lg font-semibold text-text-bright truncate">
                  {monthOffset === 0 ? 'Month' : formatDate(viewMonth, timezone, { month: 'short', year: 'numeric' })}
                </h2>
                <NavArrow direction="right" onClick={() => setMonthOffset((o) => o + 1)} />
              </div>
              <button onClick={() => navigate('/calendar')} className="text-primary-light text-sm font-medium shrink-0">View All →</button>
            </div>
            <MonthAgendaView date={viewMonth} events={scheduleEvents} referenceTime={highlightNow} autoScrollRelevant={monthOffset === 0} />
          </div>
        );

      case 'chores':
        return (
          <div className="horizon-family-widget flex h-full flex-col">
            <p className="dashboard-eyebrow mb-1">Family progress · today</p>
            <FamilyProgressWidget members={dashboard?.family ?? []} templates={dashboard?.choreTemplates ?? []} tasks={dashboard?.vikunja} />
          </div>
        );

      case 'tasks':
        return <TaskStatusCard status={dashboard?.vikunja} onOpen={() => navigate('/tasks')} />;

      case 'services':
        return <GatusWidget compact />;

      case 'media':
        return <SeerrWidget compact />;

      case 'sanders-cash':
        return (
          <>
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-semibold text-text-bright">Sanders Cash</h2>
              <button onClick={() => navigate('/sanders-cash')} className="text-primary-light text-sm font-medium">View All →</button>
            </div>
            <Leaderboard compact accounts={accounts} onSelect={() => navigate('/sanders-cash')} />
          </>
        );

      case 'weather':
        return <HorizonWeather weather={dashboard?.weather} />;

      case 'notes': {
        const pinned = familyNotes.filter((note) => note.pinned && !note.archived).slice(0, 3);
        return <div className="flex h-full cursor-pointer flex-col" onClick={() => navigate('/notes')}><div className="mb-2 flex items-center justify-between"><h2 className="text-lg font-semibold text-text-bright">Family notes</h2><span className="text-sm font-medium text-primary-light">View all →</span></div>{pinned.length ? <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">{pinned.map((note) => <div key={note.id} className="rounded-lg border border-warning/15 bg-warning/[.06] px-3 py-2"><div className="flex justify-between gap-2"><b className="truncate text-sm text-ink">{note.title}</b><span className="text-warning">◆</span></div><p className="mt-0.5 line-clamp-1 text-xs text-ink-muted">{note.content || 'Drawing note'}</p></div>)}</div> : <div className="grid flex-1 place-items-center text-center text-sm text-ink-muted">Pin a note to keep it here.</div>}</div>;
      }

      case 'countdowns': {
        const items = countdownData?.countdowns ?? [];
        return <div className="flex h-full flex-col"><div className="mb-2 flex items-center justify-between"><div><p className="dashboard-eyebrow">Active and upcoming</p><h2 className="text-lg font-semibold text-text-bright">Coming up</h2></div><button onClick={() => navigate('/countdowns')} className="text-xs font-medium text-primary-light">View all →</button></div><HorizonCountdowns items={items} /></div>;
      }

      case 'timers':
        return <div className="flex h-full flex-col"><div className="mb-1"><p className="dashboard-eyebrow">Running now</p><h2 className="text-lg font-semibold text-text-bright">Timers</h2></div><HorizonTimers /></div>;

      default:
        return null;
    }
  };

  const hiddenCards = CARD_DEFS.filter((d) => !layout.cards.some((c) => c.id === d.id));

  const cardPulse = (id: string): 'red' | 'peach' | 'pink' | undefined => {
    if (id === 'services') {
      if (serviceStatus.failing > 0) return 'red';
      if (serviceStatus.unstable > 0) return 'peach';
    }
    if (id === 'media' && mediaPending > 0) return 'pink';
    return undefined;
  };

  const compactCards = useMemo(() => filterCardOrder(COMPACT_CARD_ORDER, layout.cards), [layout.cards]);
  const mediumCards = useMemo(() => filterCardOrder(MEDIUM_CARD_ORDER, layout.cards), [layout.cards]);
  const showSkeleton = !dashboard;

  return (
    <div ref={contentRef} className="home-dashboard home-dashboard--horizon flex h-full flex-col p-[var(--page-gutter)]">
      {editingWide && (
        <div className="mb-3 bg-primary-light/10 border border-primary-light/20 rounded-xl px-4 py-2.5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-4">
            <div className="text-sm text-text-bright">
              <span className="font-semibold">Editing layout</span>
              <span className="text-text-dim ml-2">Drag to move. Drag edges to resize.</span>
            </div>
            <button
              onClick={toggleMode}
              className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                layout.mode === 'fill'
                  ? 'bg-primary-light/15 text-primary-light'
                  : 'bg-surface-light text-text-dim hover:text-text-bright'
              }`}
            >
              Fit to page
            </button>
            <button
              onClick={applySimpleKiosk}
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium bg-surface-light text-text-dim hover:text-text-bright"
            >
              Simple kiosk
            </button>
            {renderMode === 'scroll' && layout.mode === 'fill' && (
              <span className="text-xs text-text-dim">Too short to fit — scrolling for this session</span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <button onClick={cancelEditing} className="text-text-dim text-sm font-medium hover:text-text-bright transition-colors">
              Cancel
            </button>
            <button onClick={() => setEditing(false)} className="text-primary-light text-sm font-semibold">
              Done
            </button>
          </div>
        </div>
      )}

      <div
        ref={gridAreaRef}
        className={`flex-1 min-h-0 ${tier === 'wide' && renderMode === 'fill' ? 'overflow-hidden' : 'overflow-y-auto'}`}
      >
        {tier === 'wide' && (
          <div className={renderMode === 'fill' ? 'flex flex-col h-full' : 'flex flex-col'}>
            <div className={renderMode === 'fill' ? 'flex-1 min-h-0' : undefined}>
              <DashboardGrid layout={effectiveLayout} mode={renderMode} editing={editingWide} containerRef={gridRef}>
                {layout.cards.map((card) => {
                  const def = CARD_DEFS.find((d) => d.id === card.id);
                  if (!def) return null;
                  return (
                    <GridCard
                      key={card.id}
                      card={card}
                      label={def.label}
                      editing={editingWide}
                      allCards={layout.cards}
                      containerRef={gridRef}
                      gridMode={renderMode}
                      totalRows={effectiveTotalRows}
                      pulseColor={cardPulse(card.id)}
                      onMove={handleMove}
                      onSwap={handleSwap}
                      onResize={handleResize}
                      onRemove={handleRemove}
                    >
                      <ErrorBoundary>
                        {showSkeleton ? <CardSkeleton /> : renderCard(card.id)}
                      </ErrorBoundary>
                    </GridCard>
                  );
                })}
              </DashboardGrid>
            </div>

            {editingWide && hiddenCards.length > 0 && (
              <div className="bg-surface rounded-[14px] p-4 mt-3 shrink-0">
                <p className="text-text-dim text-xs font-medium uppercase tracking-wide mb-2">Add card</p>
                <div className="flex flex-wrap gap-2">
                  {hiddenCards.map((def) => (
                    <button
                      key={def.id}
                      onClick={() => handleAdd(def.id)}
                      className="flex items-center gap-1.5 bg-surface-light hover:bg-surface-lighter text-text-dim hover:text-text-bright px-3 py-1.5 rounded-lg text-sm transition-colors"
                    >
                      <span className="text-text-dim">{CARD_ICONS[def.id]}</span>
                      <span>{def.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {tier === 'medium' && (
          <div
            className="grid"
            style={{
              gridTemplateColumns: `repeat(${MEDIUM_GRID_COLS}, minmax(0, 1fr))`,
              gridAutoRows: 'min-content',
              gap: 'var(--dashboard-gap)',
            }}
          >
            {mediumCards.map((cardId) => (
              <FlowCard
                key={cardId}
                cardId={cardId}
                pulseColor={cardPulse(cardId)}
                style={{ gridColumn: `span ${MEDIUM_CARD_LAYOUT[cardId].colSpan}`, minHeight: MEDIUM_CARD_LAYOUT[cardId].minHeight }}
              >
                <ErrorBoundary>
                  {showSkeleton ? <CardSkeleton /> : renderCard(cardId)}
                </ErrorBoundary>
              </FlowCard>
            ))}
          </div>
        )}

        {tier === 'compact' && (
          <div className="flex flex-col" style={{ gap: 'var(--dashboard-gap)' }}>
            {compactCards.map((cardId) => (
              <FlowCard key={cardId} cardId={cardId}>
                {showSkeleton ? <CardSkeleton /> : renderCard(cardId)}
              </FlowCard>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Card surface used by the two flow tiers. Height is intrinsic: content is
 * never squeezed into a fixed box, so calendar and weather content stays
 * reachable. Wide mode uses GridCard instead, which owns drag/resize.
 */
function FlowCard({
  cardId, pulseColor, style, children,
}: {
  cardId: string;
  pulseColor?: 'red' | 'peach' | 'pink';
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      data-card-id={cardId}
      data-editing="false"
      className={`dashboard-card bg-surface-light rounded-[14px] border border-surface-lighter relative overflow-hidden ${
        pulseColor ? DASHBOARD_PULSE_CLASS[pulseColor] : ''
      }`}
      style={style}
    >
      <div className="@container relative z-[1] w-full h-full overflow-hidden">
        <div className="dashboard-card-content flex flex-col overflow-y-auto overflow-x-hidden h-full">
          {children}
        </div>
      </div>
    </div>
  );
}

function BriefingCard() {
  const [clock, setClock] = useState(new Date());
  const timezone = useTimezone();

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  const greeting = getGreeting(clock, timezone);

  return (
    <div className="briefing-hero relative flex h-full min-h-0 items-center gap-x-8 overflow-hidden">
      <div className="briefing-clock relative z-[1] shrink-0">
        <p className="briefing-date">{formatDate(clock, timezone, { weekday: 'long', month: 'long', day: 'numeric' })}</p>
        <p className="briefing-time bg-gradient-to-r from-white via-info to-highlight bg-clip-text font-black text-transparent tabular-nums">
          {formatTime(clock, timezone, { hour: 'numeric', minute: '2-digit' })}
        </p>
        <p className="briefing-greeting">{greeting}</p>
      </div>
      <div className="briefing-summary relative z-[1] min-w-0 flex-1 overflow-y-auto px-3 py-2">
        <p className="dashboard-eyebrow mb-1 text-highlight">✦ AI family summary</p>
        <DailyBriefingCard compact />
      </div>
    </div>
  );
}

function CardSkeleton() {
  return (
    <div className="h-full animate-pulse space-y-2">
      <div className="h-4 w-24 rounded bg-surface-lighter" />
      <div className="h-3 w-full rounded bg-surface-lighter/70" />
      <div className="h-3 w-4/5 rounded bg-surface-lighter/50" />
    </div>
  );
}

function TaskStatusCard({ status, onOpen }: { status: DashboardPayload['vikunja'] | undefined; onOpen: () => void }) {
  if (!status) return <div><h2 className="text-lg font-semibold text-text-bright">Parent tasks</h2><p className="mt-2 text-sm text-text-dim">Task status unavailable</p></div>;
  return <button onClick={onOpen} className="flex h-full w-full flex-col text-left"><div className="flex items-center justify-between"><div><p className="dashboard-eyebrow">Adults · current</p><h2 className="text-lg font-semibold text-text-bright">Parent tasks</h2></div><span className="text-xs font-medium text-primary-light">View all →</span></div><div className="mt-3 grid flex-1 grid-cols-3 gap-2"><div className="grid place-items-center border-t-2 border-brand bg-brand/[.05] text-center"><strong className="text-2xl text-ink">{status.total}</strong><small className="text-ink-faint">Open</small></div><div className="grid place-items-center border-t-2 border-warning bg-warning/[.05] text-center"><strong className="text-2xl text-warning">{status.dueToday}</strong><small className="text-ink-faint">Due today</small></div><div className="grid place-items-center border-t-2 border-negative bg-negative/[.05] text-center"><strong className="text-2xl text-negative">{status.overdue}</strong><small className="text-ink-faint">Overdue</small></div></div></button>;
}

function NavArrow({ direction, onClick }: { direction: 'left' | 'right'; onClick: () => void }) {
  return (
    <button
      onClick={(e) => { e.stopPropagation(); onClick(); }}
      className="w-7 h-7 flex items-center justify-center rounded-full text-text-dim hover:text-text-bright hover:bg-surface-light active:scale-90 transition-all"
    >
      {direction === 'left' ? '‹' : '›'}
    </button>
  );
}

function formatWeekLabel(weekStart: Date, timezone: string): string {
  const weekEnd = new Date(weekStart);
  weekEnd.setDate(weekEnd.getDate() + 6);
  const startStr = formatDate(weekStart, timezone, { month: 'short', day: 'numeric' });
  const endStr = formatDate(weekEnd, timezone, { month: 'short', day: 'numeric' });
  return `${startStr} – ${endStr}`;
}

function getGreeting(date: Date, timezone: string): string {
  const hour = getHour(date, timezone);
  if (hour < 12) return 'Good Morning';
  if (hour < 17) return 'Good Afternoon';
  return 'Good Evening';
}
