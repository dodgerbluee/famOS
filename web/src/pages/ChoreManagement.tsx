import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type ChoreTemplate, type FamilyMember } from '../api/client';
import { Dialog } from '../components/ui/Dialog';
import { Select } from '../components/ui/Select';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { invalidateQueriesWithPrefix, useQuery } from '../lib/query';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../lib/timezone';
import { ChoreForm } from './Chores';

interface Assignment {
  memberId: string;
  memberName: string;
  projectId: number;
  taskId: number;
  schedule?: string;
  nextDue?: string;
  state: string;
  scheduleMismatch?: boolean;
}

interface HistoryChore extends ChoreTemplate {
  assignments: Assignment[];
}

interface HistoryEntry {
  date: string;
  memberId: string;
  memberName: string;
  taskId: number;
  status: 'done' | 'open' | 'unrecorded';
  completedAt?: string;
}

interface HistoryResponse {
  chores?: HistoryChore[];
  chore?: HistoryChore;
  entries: HistoryEntry[];
  previousEnd?: string;
  fetchFailures?: string[];
}

const historyPath = '/api/chore-templates/history';
const control = 'min-h-10 rounded-control border border-border-subtle bg-panel px-3 py-2 text-sm text-ink';
const frequencyLabels: Record<string, string> = { daily: 'Daily', weekly: 'Weekly', once: 'One-time', custom: 'Custom' };
const statusLabel = { done: 'Done', open: 'Open', unrecorded: 'No check-off recorded' };
const dateOptions = { year: 'numeric', month: 'short', day: 'numeric' } as const;

export function ChoreManagement() {
  const { user, hasPermission } = useAuth();
  const canManage = user?.role !== 'kiosk' && hasPermission('chores.manage');
  const timezone = useTimezone();
  const currencyName = useCurrencyName();
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState(false);
  const [actionError, setActionError] = useState('');
  const today = getDateKey(new Date(), timezone);
  const requestedEnd = params.get('end') ?? '';
  const validEnd = /^\d{4}-\d{2}-\d{2}$/.test(requestedEnd) && Number.isFinite(Date.parse(requestedEnd));
  const end = validEnd && requestedEnd <= today ? requestedEnd : today;
  const catalog = useQuery<HistoryResponse>(canManage ? historyPath : null, () => api.get(historyPath));
  const chores = catalog.data?.chores ?? [];
  const id = params.get('id') ?? chores.find(chore => chore.active)?.id ?? chores[0]?.id;
  const detailPath = canManage && id ? `${historyPath}?${new URLSearchParams({ id, end })}` : null;
  const detail = useQuery<HistoryResponse>(detailPath, () => api.get(detailPath!));
  const { data: members = [] } = useQuery<FamilyMember[]>(canManage ? '/api/family' : null, () => api.get('/api/family'));
  const chore = detail.data?.chore;
  const needsRepair = chore?.active && chore.assignments.some(assignment =>
    assignment.scheduleMismatch || assignment.state === 'Missing task'
  );
  const failures = detail.data?.fetchFailures ?? catalog.data?.fetchFailures;
  const start = addDaysInTimezone(fromDateKey(end, timezone), -29, timezone);

  const selectChore = (nextId: string) => {
    setEditing(false);
    setActionError('');
    setParams({ id: nextId });
  };

  const refresh = () => {
    setEditing(false);
    invalidateQueriesWithPrefix('/api/chore-templates');
    invalidateQueriesWithPrefix('/api/dashboard');
  };

  const removeChore = async () => {
    if (!chore || !window.confirm(`Remove ${chore.title} from the active chores list?`)) return;
    try {
      await api.delete(`/api/chore-templates/${encodeURIComponent(chore.id)}`);
      refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not remove chore.');
    }
  };

  return (
    <main className="mx-auto max-w-5xl space-y-4 px-[var(--page-gutter)] py-4">
      <header>
        <Link to="/chores" className="inline-flex min-h-8 items-center text-sm font-medium text-brand-soft">← Chores</Link>
        <h1 className="text-2xl font-bold text-ink">Manage chores</h1>
      </header>
      {!canManage ? <p className="text-ink-muted">You need permission to manage chores.</p> : <>
        {catalog.loading && <p role="status" className="text-ink-muted">Loading chores…</p>}
        {catalog.error && <p role="alert" className="text-negative">Could not load the chore list.</p>}
        {failures && failures.length > 0 && <p role="status" className="rounded-control border border-border-subtle bg-panel p-3 text-sm text-ink-muted">Vikunja project unavailable for {failures.join(', ')}. Saved check-offs are shown where Horizon has a task link.</p>}
        {chores.length > 0 && (
          <label className="flex flex-col gap-1 text-sm font-medium text-ink-muted sm:max-w-lg">
            Chore
            <Select value={id ?? ''} onValueChange={selectChore} className={control}>
              {id && !chores.some(item => item.id === id) && <option value={id}>Selected chore unavailable</option>}
              {chores.map(item => <option key={item.id} value={item.id}>
                {item.title}{item.assignments.length > 0 ? ` · ${[...new Set(item.assignments.map(a => a.memberName))].join(', ')}` : ''}{item.active ? '' : ' (Archived)'}
              </option>)}
            </Select>
          </label>
        )}
        {!catalog.loading && !catalog.error && chores.length === 0 && <p className="text-ink-muted">No chores found.</p>}
        {detail.loading && <p role="status" className="text-ink-muted">Loading chore history…</p>}
        {detail.error && <p role="alert" className="text-negative">{detail.error.message}</p>}
        {chore && <>
          <section className="space-y-3 rounded-card border border-border-subtle bg-panel p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-ink">{chore.icon} {chore.title}</h2>
                <p className="text-sm text-ink-muted">{chore.active ? 'Active' : 'Archived'} · Configured frequency {frequencyLabels[chore.recurrence] || chore.recurrence}</p>
              </div>
              {chore.active && <button type="button" className={control} onClick={() => { setActionError(''); setEditing(true); }}>{needsRepair ? 'Review and repair' : 'Edit chore'}</button>}
            </div>
            {needsRepair && <p className="rounded-control border border-border-subtle bg-panel-raised p-3 text-sm text-ink">Some assignments need attention. Review and save the chore to sync its frequency and recreate missing task links for the selected children.</p>}
            <ul className="divide-y divide-border-subtle">
              {chore.assignments.map(assignment => <li key={`${assignment.memberId}-${assignment.taskId}`} className="py-2 text-sm">
                <p className="font-medium text-ink">{assignment.memberName} <span className="font-normal text-ink-muted">· {assignment.state}</span></p>
                <p className="text-ink-muted">
                  {[
                    assignment.schedule && `Vikunja frequency ${assignment.schedule}`,
                    assignment.nextDue && `Vikunja date ${formatDate(assignment.nextDue, timezone, dateOptions)}`,
                    assignment.projectId && `Project #${assignment.projectId}`,
                    assignment.taskId && `Task #${assignment.taskId}`,
                  ].filter(Boolean).join(' · ')}
                </p>
                {assignment.scheduleMismatch && <p className="text-sm font-medium text-negative">Schedule needs repair</p>}
              </li>)}
            </ul>
          </section>
          <section className="space-y-3 rounded-card border border-border-subtle bg-panel p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-ink">Dated history</h2>
                <p className="text-sm text-ink-muted">{formatDate(start, timezone, dateOptions)} – {formatDate(fromDateKey(end, timezone), timezone, dateOptions)}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className={`${control} disabled:opacity-40`} disabled={!detail.data?.previousEnd} onClick={() => setParams({ id: chore.id, end: detail.data!.previousEnd! })}>Older</button>
                {end !== today && <button type="button" className={control} onClick={() => setParams({ id: chore.id })}>Latest</button>}
                <label className="flex items-center gap-2 text-sm text-ink-muted">
                  Through
                  <input type="date" className={control} value={end} max={today} onChange={event => { if (event.target.value) setParams({ id: chore.id, end: event.target.value }); }} />
                </label>
              </div>
            </div>
            <p className="text-sm text-ink-muted">Past dates come from saved check-offs and the current schedule. A missing check-off can mean the chore was skipped or that no record is available.</p>
            {detail.data?.entries.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-ink-muted"><tr className="border-b border-border-subtle">
                    <th scope="col" className="px-2 py-2">Chore date</th>
                    <th scope="col" className="px-2 py-2">Child</th>
                    <th scope="col" className="px-2 py-2">Status</th>
                    <th scope="col" className="px-2 py-2">Checked off at</th>
                  </tr></thead>
                  <tbody className="divide-y divide-border-subtle">
                    {detail.data.entries.map(entry => (
                      <tr key={`${entry.date}-${entry.memberId}-${entry.taskId}`} className="align-top">
                        <td className="whitespace-nowrap px-2 py-2">{formatDate(fromDateKey(entry.date, timezone), timezone, dateOptions)}</td>
                        <td className="px-2 py-2">{entry.memberName}</td>
                        <td className={`px-2 py-2 ${entry.status === 'done' ? 'text-positive' : 'text-ink-muted'}`}>{statusLabel[entry.status]}</td>
                        <td className="px-2 py-2 text-ink-muted">{entry.completedAt ? formatDate(entry.completedAt, timezone, { ...dateOptions, hour: 'numeric', minute: '2-digit' }) : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-sm text-ink-muted">No recorded or scheduled occurrences in this date range.</p>}
          </section>
        </>}
        {editing && chore && <Dialog title="Edit chore" onClose={() => setEditing(false)}>
          {actionError && <p role="alert" className="mb-3 text-sm text-negative">{actionError}</p>}
          <ChoreForm
            kids={members.filter(member => member.role === 'kid' && member.choresEnabled !== false)}
            pausedKids={members.filter(member => member.role === 'kid' && member.choresEnabled === false)}
            editingTemplate={chore}
            currencyName={currencyName}
            onSave={refresh}
            onCancel={() => setEditing(false)}
            onDelete={removeChore}
          />
        </Dialog>}
      </>}
    </main>
  );
}
