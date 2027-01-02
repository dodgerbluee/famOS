import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Select } from '../components/ui/Select';
import { Dialog } from '../components/ui/Dialog';
import { useActivity } from '../hooks/useActivity';
import { useToday } from '../hooks/useNow';
import { addDaysInTimezone, formatDate, getDateKey, todayInTimezone, useTimezone } from '../lib/timezone';

type Kind = 'chore' | 'task';

function statusClass(total: number, completed: number, today: boolean) {
  if (total === 0) return 'day-skip';
  if (completed >= total) return 'text-[#07180f] bg-emerald-500 border-emerald-300/40';
  if (completed > 0) return 'text-[#07180f] bg-amber-400 border-amber-200/40';
  if (today) return 'text-ink bg-panel-hover border-brand-soft/70';
  return 'text-[#07180f] bg-rose-500 border-rose-300/40';
}

export function Activity({ kind }: { kind: Kind }) {
  const timezone = useTimezone();
  const [memberId, setMemberId] = useState('all');
  const [period, setPeriod] = useState(0);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => getDateKey(new Date(), timezone));
  const today = useToday();
  const { data = [], error } = useActivity(kind);
  const chores = kind === 'chore';

  const members = useMemo(() => {
    const byId = new Map<string, string>();
    data.filter((row) => row.kind === kind).forEach((row) => byId.set(row.memberId, row.memberName));
    return [...byId].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data, kind]);

  const dates = useMemo(() => {
    const today = todayInTimezone(timezone);
    return Array.from({ length: 28 }, (_, index) => getDateKey(addDaysInTimezone(today, index - 27 - period * 28, timezone), timezone));
  }, [period, timezone]);

  const totals = useMemo(() => {
    const result = new Map<string, { total: number; completed: number }>();
    for (const row of data) {
      if (row.kind !== kind || (memberId !== 'all' && row.memberId !== memberId)) continue;
      const current = result.get(row.dateKey) ?? { total: 0, completed: 0 };
      current.total += row.total;
      current.completed += row.completed;
      result.set(row.dateKey, current);
    }
    return result;
  }, [data, kind, memberId]);

  const selectedDay = dates.includes(selectedDate) ? selectedDate : dates[dates.length - 1];
  const selectedRows = data.filter((row) => row.kind === kind && row.dateKey === selectedDay && (memberId === 'all' || row.memberId === memberId));
  const selectedTotal = selectedRows.reduce((sum, row) => sum + row.total, 0);
  const selectedCompleted = selectedRows.reduce((sum, row) => sum + row.completed, 0);

  return (
    <div className="flex flex-col gap-2 px-[var(--page-gutter)] py-3 sm:gap-3 sm:py-4">
      <header className="flex items-center justify-between gap-2">
        <div>
          <Link to={chores ? '/chores' : '/tasks'} className="inline-flex min-h-7 items-center text-xs font-medium text-brand-soft">← {chores ? 'Chores' : 'Tasks'}</Link>
          <h1 className="text-xl font-bold tracking-tight text-ink sm:text-2xl">{chores ? 'Chore activity' : 'Task activity'}</h1>
        </div>
        <Select aria-label="Activity member" value={memberId} onValueChange={setMemberId} className="w-[8rem] shrink-0 px-2 text-xs sm:w-40">
          <option value="all">Everyone</option>
          {members.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </Select>
      </header>

      <section className="rounded-card border border-border-subtle bg-panel p-2.5 sm:p-3">
        <div className="mb-2 flex items-center justify-between gap-1">
          <button type="button" aria-label="Older activity" disabled={period === 2} onClick={() => setPeriod(period + 1)} className="grid size-11 place-items-center rounded-control border border-border-subtle text-lg text-ink disabled:opacity-35">‹</button>
          <h2 className="text-center text-sm font-semibold text-ink">{period ? `${formatDate(`${dates[0]}T12:00:00Z`, 'UTC', { month: 'short', day: 'numeric' })} – ${formatDate(`${dates[27]}T12:00:00Z`, 'UTC', { month: 'short', day: 'numeric' })}` : 'Last 4 weeks'}</h2>
          <button type="button" aria-label="Newer activity" disabled={period === 0} onClick={() => setPeriod(period - 1)} className="grid size-11 place-items-center rounded-control border border-border-subtle text-lg text-ink disabled:opacity-35">›</button>
        </div>
        {error ? <p className="p-3 text-center text-sm text-negative">Could not load activity.</p> : (
          <div className="grid grid-cols-7 gap-1" aria-label={`${kind} completion calendar`}>
            {dates.slice(0, 7).map(dateKey => <span key={dateKey} aria-hidden="true" className="text-center text-xs font-medium text-ink-muted">{formatDate(`${dateKey}T12:00:00Z`, 'UTC', { weekday: 'short' })}</span>)}
            {dates.map(dateKey => {
              const count = totals.get(dateKey) ?? { total: 0, completed: 0 };
              const label = `${Number(dateKey.slice(-2))}, ${formatDate(`${dateKey}T12:00:00Z`, 'UTC', { weekday: 'long', month: 'long' })}: ${count.completed} of ${count.total} complete`;
              return <button key={dateKey} type="button" title={label} aria-label={label} aria-pressed={selectedDay === dateKey} onClick={() => setSelectedDate(dateKey)} className={`grid min-h-11 place-items-center rounded-md border text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-brand aria-pressed:ring-2 aria-pressed:ring-brand-soft ${statusClass(count.total, count.completed, dateKey === today)}`}>{Number(dateKey.slice(-2))}</button>;
            })}
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-2xs text-ink-muted">
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-emerald-500" />All done</span>
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-amber-400" />Some</span>
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm bg-rose-500" />Missed</span>
          <span className="flex items-center gap-1"><i className="day-skip size-2.5 rounded-sm border" />Nothing to do</span>
          <span className="flex items-center gap-1"><i className="size-2.5 rounded-sm border border-brand-soft/70 bg-panel-hover" />Today, not started</span>
        </div>
      </section>

      <section className="flex flex-wrap items-center justify-between gap-2 rounded-card border border-border-subtle bg-panel px-3 py-2">
        <div>
          <h2 className="text-sm font-semibold text-ink">{formatDate(`${selectedDay}T12:00:00Z`, 'UTC', { weekday: 'short', month: 'short', day: 'numeric' })}</h2>
          <p className="text-xs text-ink-muted">{selectedTotal ? `${selectedCompleted} of ${selectedTotal} complete` : 'Nothing recorded'}</p>
        </div>
        {selectedRows.length > 0 && <button type="button" onClick={() => setDetailsOpen(true)} className="min-h-11 rounded-control border border-border px-3 text-xs font-semibold text-brand-soft">Day details</button>}
      </section>

      {detailsOpen && (
        <Dialog title="Day details" onClose={() => setDetailsOpen(false)}>
          <ul className="divide-y divide-border-subtle">
            {selectedRows.map(row => <li key={row.memberId} className="flex justify-between gap-3 py-2 text-sm"><span>{row.memberName}</span><span className="shrink-0 tabular-nums text-brand-soft">{row.completed} of {row.total}</span></li>)}
          </ul>
        </Dialog>
      )}
    </div>
  );
}
