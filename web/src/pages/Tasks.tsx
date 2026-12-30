import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, memberTasksPath, type FamilyMember, type VikunjaTaskSimple } from '../api/client';
import { useActivity } from '../hooks/useActivity';
import { WeekStrip } from '../components/chores/RecentActivity';
import { Avatar } from '../components/ui/Avatar';
import { Dialog } from '../components/ui/Dialog';
import { Select } from '../components/ui/Select';
import { EmptyState, LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQueriesWithPrefix, updateQueryData, useQuery } from '../lib/query';
import { compareTasks, taskDateKey, taskGroup, type TaskGroup } from '../lib/taskDates';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../lib/timezone';
import { toast, toastError } from '../lib/toast';

const GROUPS: { id: Exclude<TaskGroup, 'done'>; title: string }[] = [
  { id: 'overdue', title: 'Overdue' },
  { id: 'today', title: 'Today' },
  { id: 'week', title: 'Next 7 days' },
  { id: 'anytime', title: 'Anytime' },
  { id: 'later', title: 'Later' },
];

export function Tasks() {
  const { user, hasPermission } = useAuth();
  const timezone = useTimezone();
  const today = getDateKey(new Date(), timezone);
  const [params, setParams] = useSearchParams();
  const [editing, setEditing] = useState<VikunjaTaskSimple | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const { data: members, error: familyError, refetch: reloadFamily } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const adults = (members ?? []).filter((member) => member.role === 'admin' || member.role === 'parent');
  const wanted = params.get('memberId') ?? user?.memberId;
  const person = adults.find((member) => member.id === wanted) ?? adults[0];
  const path = person?.vikunjaProjectId ? memberTasksPath(person.id) : null;
  const { data: tasks, error, loading, refetch } = useQuery<VikunjaTaskSimple[]>(path, () => api.get(path!), { refetchInterval: 60_000 });
  const { data: activity = [] } = useActivity('task');
  const canManage = hasPermission('tasks.manage');
  const canComplete = hasPermission('tasks.complete');

  const sorted = [...(tasks ?? [])].sort(compareTasks);
  const inGroup = (group: TaskGroup) => sorted.filter((task) => taskGroup(task, today, timezone) === group);
  const done = inGroup('done');
  const open = sorted.length - done.length;
  const pressing = inGroup('overdue').length + inGroup('today').length;

  const refresh = () => {
    for (const prefix of ['/api/tasks', '/api/activity', '/api/dashboard']) invalidateQueriesWithPrefix(prefix);
  };

  const toggle = async (task: VikunjaTaskSimple) => {
    if (!path || busy.has(task.id)) return;
    const show = (value: boolean) => updateQueryData<VikunjaTaskSimple[]>(path, (list) => list.map((item) => (item.id === task.id ? { ...item, done: value } : item)));
    setBusy((current) => new Set(current).add(task.id));
    show(!task.done);
    try {
      await api.post(`/api/tasks/${task.id}/${task.done ? 'uncomplete' : 'complete'}`, {});
    } catch (err) {
      show(task.done);
      toastError(err, 'Could not save that. Try again.');
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
      refresh();
    }
  };

  const row = (task: VikunjaTaskSimple) => (
    <TaskRow key={task.id} task={task} today={today} disabled={!canComplete || busy.has(task.id)} onToggle={() => toggle(task)} onEdit={canManage ? () => setEditing(task) : undefined} />
  );

  return (
    <div className="mx-auto max-w-[110rem] space-y-4 px-[var(--page-gutter)] py-3">
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Tasks</h1>
          {tasks && <p className="text-sm text-ink-muted">{open === 0 ? 'All caught up' : pressing ? `${pressing} ${pressing === 1 ? 'needs' : 'need'} attention today` : `Nothing due today · ${open} open`}</p>}
        </div>
        <Link to="/tasks/activity" className="hz-button">History</Link>
      </header>

      {adults.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Whose tasks">
          {adults.map((member) => (
            <button key={member.id} type="button" className="hz-person" aria-pressed={member.id === person?.id} onClick={() => setParams({ memberId: member.id }, { replace: true })}>
              <Avatar name={member.name} color={member.color} photo={member.avatarUrl} size={32} />{member.name}
            </button>
          ))}
        </div>
      )}

      {canManage && person?.vikunjaProjectId ? <QuickAdd key={person.id + today} person={person} today={today} onAdded={refresh} /> : null}
      {familyError && <LoadError what="your family" shown={members !== undefined} onRetry={reloadFamily} />}
      {error && <LoadError what="tasks" shown={tasks !== undefined} onRetry={refetch} />}
      {loading && <LoadingRows label="Loading tasks" />}
      {person && !person.vikunjaProjectId && (
        <EmptyState icon="🗂️" title={`${person.name} has no task list yet`}>
          It is being made now. If this stays, check that Vikunja is reachable.
        </EmptyState>
      )}
      {tasks && open === 0 && !error && (
        <EmptyState icon="🎉" title="All caught up">{canManage ? 'Add something above when it comes to mind.' : 'Nothing left to do.'}</EmptyState>
      )}

      <div className="hz-task-groups">
        {GROUPS.map(({ id, title }) => {
          const items = inGroup(id);
          if (!items.length) return null;
          return (
            <section key={id} data-group={id} aria-label={title}>
              <h2>{title} <span>{items.length}</span></h2>
              <ul>{items.map(row)}</ul>
            </section>
          );
        })}
      </div>

      {done.length > 0 && (
        <details className="hz-details">
          <summary>Done ({done.length})</summary>
          <ul className="hz-task-list">{done.slice(0, 50).map(row)}</ul>
        </details>
      )}
      {person && activity.length > 0 && <div className="max-w-sm"><WeekStrip days={activity} memberId={person.id} today={today} /></div>}

      {editing && <EditTask task={editing} timezone={timezone} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
    </div>
  );
}

const REPEATS = [['none', 'Never'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['biweekly', 'Every 2 weeks'], ['monthly', 'Monthly']];

function RepeatSelect({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Select aria-label="Repeats" value={value} onValueChange={onChange} className="hz-input">
      {value === 'custom' && <option value="custom">As set in Vikunja</option>}
      {REPEATS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </Select>
  );
}

function TaskRow({ task, today, disabled, onToggle, onEdit }: { task: VikunjaTaskSimple; today: string; disabled: boolean; onToggle: () => void; onEdit?: () => void }) {
  const timezone = useTimezone();
  const due = taskDateKey(task.dueDate, timezone);
  const start = taskDateKey(task.startDate, timezone);
  const short = (key: string) => formatDate(fromDateKey(key, timezone), timezone, { weekday: 'short', month: 'short', day: 'numeric', ...(key.slice(0, 4) !== today.slice(0, 4) && { year: 'numeric' }) });
  const notes = [
    start && start > today && `Starts ${short(start)}`,
    due && (due === today ? 'Today' : `${due < today && !task.done ? 'Was due' : 'Due'} ${short(due)}`),
    task.recurring && '↻ Repeats',
    task.priority >= 3 && 'High priority',
  ].filter(Boolean);
  return (
    <li>
      <button type="button" role="checkbox" aria-checked={task.done} className="hz-check" disabled={disabled} onClick={onToggle}>
        <span aria-hidden="true" className="hz-check-mark">✓</span>
        <span className="hz-check-copy"><b>{task.title}</b>{notes.length > 0 && <small>{notes.join(' · ')}</small>}</span>
      </button>
      {onEdit && <button type="button" className="hz-more" aria-label={`Edit ${task.title}`} onClick={onEdit}>⋯</button>}
    </li>
  );
}

function QuickAdd({ person, today, onAdded }: { person: FamilyMember; today: string; onAdded: () => void }) {
  const { user } = useAuth();
  const timezone = useTimezone();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(today);
  const [start, setStart] = useState('');
  const [repeat, setRepeat] = useState('none');
  const [saving, setSaving] = useState(false);
  const tomorrow = getDateKey(addDaysInTimezone(fromDateKey(today, timezone), 1, timezone), timezone);
  const options = [{ label: 'Today', value: today }, { label: 'Tomorrow', value: tomorrow }, { label: 'Anytime', value: '' }];
  const mine = person.id === user?.memberId;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || saving) return;
    setSaving(true);
    try {
      await api.post('/api/tasks', { title: title.trim(), startDate: start || undefined, dueDate: due || undefined, repeat, memberId: person.id });
      toast(mine ? 'Task added' : `Added to ${person.name}'s tasks`, 'success');
      setTitle('');
      setStart('');
      setRepeat('none');
      onAdded();
    } catch (err) {
      toastError(err, 'Could not add this task.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="hz-card space-y-3" onSubmit={submit}>
      <div className="flex gap-2">
        <input className="hz-input" aria-label={mine ? 'New task' : `New task for ${person.name}`} placeholder={mine ? 'What needs doing?' : `What should ${person.name} do?`} value={title} maxLength={250} onChange={(event) => setTitle(event.target.value)} />
        <button type="submit" className="hz-button hz-button--primary" disabled={!title.trim() || saving}>{saving ? 'Adding…' : 'Add'}</button>
      </div>
      {title.trim() && (
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex flex-wrap gap-2" role="group" aria-label="When">
            {options.map((option) => <button key={option.label} type="button" className="hz-button" aria-pressed={due === option.value} onClick={() => setDue(option.value)}>{option.label}</button>)}
          </div>
          <label className="hz-field">Due<input type="date" className="hz-input" value={due} min={start || undefined} onChange={(event) => setDue(event.target.value)} /></label>
          <label className="hz-field">Starts<input type="date" className="hz-input" value={start} max={due || undefined} onChange={(event) => setStart(event.target.value)} /></label>
          <div className="hz-field"><span>Repeats</span>
            <RepeatSelect value={repeat} onChange={setRepeat} />
          </div>
        </div>
      )}
    </form>
  );
}

function EditTask({ task, timezone, onClose, onSaved }: { task: VikunjaTaskSimple; timezone: string; onClose: () => void; onSaved: () => void }) {
  const originalDue = taskDateKey(task.dueDate, timezone) ?? '';
  const [title, setTitle] = useState(task.title);
  const [due, setDue] = useState(originalDue);
  const originalRepeat = task.repeat ?? 'none';
  const [repeat, setRepeat] = useState(originalRepeat);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setSaving(true);
    setError('');
    try {
      await work();
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this task.');
      setSaving(false);
    }
  };
  return (
    <Dialog keepsTyping title="Edit task" onClose={onClose}>
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void run(() => api.put(`/api/tasks/${task.id}`, { title: title.trim(), ...(due !== originalDue && { dueDate: due }), ...(repeat !== originalRepeat && { repeat }) })); }}>
        <label className="hz-field">Task<input className="hz-input" value={title} maxLength={250} onChange={(event) => setTitle(event.target.value)} /></label>
        <label className="hz-field">Due<input type="date" className="hz-input" value={due} onChange={(event) => setDue(event.target.value)} /></label>
        <div className="hz-field"><span>Repeats</span><RepeatSelect value={repeat} onChange={setRepeat} /></div>
        {task.recurring && <p className="text-sm text-ink-muted">This task repeats. A new due date moves the next one and keeps the schedule.</p>}
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button type="submit" className="hz-button hz-button--primary" disabled={saving || !title.trim()}>Save</button>
          <button type="button" className="hz-button" onClick={onClose}>Cancel</button>
          <button type="button" className="hz-button hz-button--danger ms-auto" disabled={saving} onClick={() => (confirming ? void run(() => api.delete(`/api/tasks/${task.id}`)) : setConfirming(true))}>{confirming ? 'Tap again to delete' : 'Delete'}</button>
        </div>
      </form>
    </Dialog>
  );
}
