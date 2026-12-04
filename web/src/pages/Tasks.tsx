import { RecentActivity } from '../components/chores/RecentActivity';
import { Select } from '../components/ui/Select';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, memberTasksPath, type FamilyMember, type VikunjaTaskSimple } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { isRecurringTaskUpcoming, taskDateKey, taskDeadlineWindow } from '../lib/taskDates';
import { invalidateQueriesWithPrefix, useQuery } from '../lib/query';
import { formatDate, getDateKey, useTimezone } from '../lib/timezone';

const taskViews = [{ value: 'recurring', label: 'Recurring' }, { value: 'one-time', label: 'One-time' }] as const;

export function Tasks() {
  const { user, hasPermission } = useAuth();
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [searchParams, setSearchParams] = useSearchParams();
  const selectedMemberId = searchParams.get('memberId');
  const view = searchParams.get('view') === 'one-time' ? 'one-time' : 'recurring';
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [startDate, setStartDate] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [repeat, setRepeat] = useState('none');
  const [actionError, setActionError] = useState('');
  const [saving, setSaving] = useState(false);

  const timezone = useTimezone();
  const todayKey = getDateKey(new Date(), timezone);
  const throughKey = taskDeadlineWindow(todayKey, timezone);
  const adults = members.filter((m) => m.role === 'admin' || m.role === 'parent');
  const canManage = hasPermission('tasks.manage');
  const effectiveMemberId = adults.some((member) => member.id === selectedMemberId)
    ? selectedMemberId
    : user?.role === 'kiosk' ? adults[0]?.id : user?.memberId;
  const tasksPath = effectiveMemberId ? memberTasksPath(effectiveMemberId) : null;
  const { data: tasks = [], loading, error, refetch: load } = useQuery<VikunjaTaskSimple[]>(tasksPath, () => api.get(tasksPath!), { staleTime: 15_000 });

  useEffect(() => {
    api.get<FamilyMember[]>('/api/family').then(setMembers).catch(() => {});
  }, []);

  const handleSubmit = async () => {
    if (!title.trim() || !effectiveMemberId) return;
    setSaving(true);
    setActionError('');
    try {
      await api.post('/api/tasks', {
        title: title.trim(),
        startDate: startDate || undefined,
        dueDate: dueDate || undefined,
        repeat,
        memberId: effectiveMemberId,
      });
      setTitle('');
      setStartDate('');
      setDueDate('');
      setShowForm(false);
      setSearchParams((params) => { params.set('view', repeat === 'none' ? 'one-time' : 'recurring'); return params; }, { replace: true });
      load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not create task.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggle = async (taskId: number, done: boolean) => {
    setActionError('');
    try {
      if (done) {
        await api.post(`/api/tasks/${taskId}/uncomplete`, {});
      } else {
        await api.post(`/api/tasks/${taskId}/complete`, {});
      }
      load();
      invalidateQueriesWithPrefix('/api/activity');
      invalidateQueriesWithPrefix('/api/dashboard');
    } catch (err) { setActionError(err instanceof Error ? err.message : 'Could not update task.'); }
  };

  const shownTasks = tasks.filter((task) => Boolean(task.recurring) === (view === 'recurring'));
  const pending = shownTasks.filter((task) => !task.done);
  const isUpcoming = (task: VikunjaTaskSimple) => Boolean(task.recurring) && isRecurringTaskUpcoming(task, todayKey, throughKey, timezone);
  const active = pending.filter(task => !isUpcoming(task));
  const upcoming = pending.filter(isUpcoming);
  const completed = shownTasks.filter((task) => task.done);

  return (
    <div className="space-y-6 p-[var(--page-gutter)]">
      <div className="horizon-page-header flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <div>
          <h1 className="text-2xl font-bold text-text-bright">Tasks</h1>
          <p className="text-text-dim text-sm mt-0.5">Each adult has their own list. Kids' to-dos live on Chores.</p>
        </div>
        <div className="flex gap-2">
          <Link to="/tasks/activity" className="flex min-h-[44px] items-center rounded-xl border border-border-subtle bg-surface-light px-4 text-sm font-medium text-text-bright hover:bg-surface-lighter">
            Activity
          </Link>
        {canManage && (
          <button
            onClick={() => { setShowForm(!showForm); setRepeat(view === 'recurring' ? 'weekly' : 'none'); }}
            className="bg-primary-light text-surface px-4 py-2 rounded-xl text-sm font-medium active:scale-95 transition-transform min-h-[44px] shrink-0"
          >
            {showForm ? 'Cancel' : '+ Add Task'}
          </button>
        )}
        </div>
      </div>

      {adults.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {adults.map((member) => (
            <button
              key={member.id}
              onClick={() => setSearchParams((params) => { params.set('memberId', member.id); return params; }, { replace: true })}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors min-h-[44px] ${
                effectiveMemberId === member.id ? '' : 'bg-surface-light text-text-dim'
              }`}
              style={effectiveMemberId === member.id ? {
                backgroundColor: member.color + '33',
                color: member.color,
                border: `1px solid ${member.color}`,
              } : undefined}
            >
              {member.name}
            </button>
          ))}
        </div>
      )}

      <RecentActivity members={adults.filter(member => member.id === effectiveMemberId)} kind="task" />

      <div role="group" aria-label="Task type" className="inline-flex gap-1 rounded-control border border-border-subtle bg-panel p-1">
        {taskViews.map(({ value, label }) => (
          <button key={value} type="button" aria-pressed={view === value} onClick={() => setSearchParams((params) => { params.set('view', value); return params; }, { replace: true })} className={`min-h-10 rounded-lg px-3 text-sm font-semibold ${view === value ? 'bg-brand/15 text-brand-soft' : 'text-ink-muted'}`}>{label}</button>
        ))}
      </div>
      {actionError && <p role="alert" className="text-sm text-negative">{actionError}</p>}

      {showForm && canManage && (
        <div className="bg-surface rounded-xl p-5 space-y-4">
          <h3 className="text-text-bright font-semibold">New Task</h3>
          <div>
            <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Title</label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Fix the fence"
              className="w-full bg-surface-light text-text-bright rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary-light"
            />
          </div>
          <label className="block text-sm text-ink-muted">
            Start date (optional)
            <input
              type="date"
              value={startDate}
              max={dueDate || undefined}
              onChange={(event) => setStartDate(event.target.value)}
              className="mt-1 block w-full rounded-control border border-border-subtle bg-panel-raised px-3 py-2 text-ink"
            />
          </label>
          <div>
            <label className="text-text-dim text-xs uppercase tracking-wide block mb-1">Due Date (optional)</label>
            <input
              type="date"
              value={dueDate}
              min={startDate || undefined}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full bg-surface-light text-text-bright rounded-lg px-3 py-2 text-sm outline-none focus:ring-1 focus:ring-primary-light"
            />
          </div>
          <label className="block text-sm text-ink-muted">
            Repeats
            <Select value={repeat} onValueChange={(value) => setRepeat(value)} className="mt-1 block w-full rounded-control border border-border-subtle bg-panel-raised px-3 py-2 text-ink">
              <option value="none">Never</option><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
            </Select>
          </label>
          <div className="flex items-center gap-3 pt-2">
            <button
              onClick={handleSubmit}
              disabled={!title.trim() || saving}
              className="bg-primary-light text-surface px-5 py-2 rounded-xl text-sm font-medium disabled:opacity-50 active:scale-95 transition-transform min-h-[44px]"
            >
              {saving ? 'Saving...' : 'Create'}
            </button>
            <button onClick={() => setShowForm(false)} className="text-text-dim text-sm font-medium min-h-[44px]">Cancel</button>
          </div>
        </div>
      )}

      <div className="grid items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1.4fr)_minmax(280px,0.6fr)]">
        {active.length > 0 && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-text-dim">To Do</h2>
            <div className="space-y-2">
              {active.map((task) => <TaskRow key={task.id} task={task} onToggle={handleToggle} />)}
            </div>
          </section>
        )}

        {upcoming.length > 0 && (
          <details>
            <summary className="cursor-pointer rounded-control border border-border-subtle bg-panel px-3 py-2 text-sm font-semibold text-ink-muted">Upcoming recurring tasks ({upcoming.length})</summary>
            <div className="mt-2 space-y-2">
              {upcoming.map((task) => <TaskRow key={task.id} task={task} onToggle={handleToggle} />)}
            </div>
          </details>
        )}

        {completed.length > 0 && (
          <section>
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-text-dim">Done</h2>
            <div className="space-y-2">
              {completed.map((task) => <TaskRow key={task.id} task={task} onToggle={handleToggle} />)}
            </div>
          </section>
        )}
      </div>

      {error && <p className="text-center text-negative">Could not load tasks.</p>}
      {!error && !loading && shownTasks.length === 0 && !showForm && (
        <p className="text-text-dim text-center py-8">
          {view === 'recurring' ? 'No recurring tasks for this family member.' : 'No one-time tasks for this family member.'}
        </p>
      )}
    </div>
  );
}

function TaskRow({ task, onToggle }: { task: VikunjaTaskSimple; onToggle: (id: number, done: boolean) => void }) {
  const timezone = useTimezone();
  const start = taskDateKey(task.startDate, timezone) && task.startDate;
  const date = task.dueDate ? new Date(task.dueDate) : null;
  const due = date && Number.isFinite(date.getTime())
    ? { text: formatDate(date, timezone, { month: 'short', day: 'numeric' }), overdue: !task.done && getDateKey(date, timezone) < getDateKey(new Date(), timezone) }
    : null;

  return (
    <div className={`bg-surface rounded-xl p-4 transition-colors ${task.done ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-3">
        <button
          onClick={() => onToggle(task.id, task.done)}
          className="flex items-center justify-center w-8 h-8 rounded-full transition-all active:scale-90 shrink-0"
          style={{
            backgroundColor: task.done ? 'var(--color-accent-green)' : 'transparent',
            border: `2px solid ${task.done ? 'var(--color-accent-green)' : 'var(--color-text-dim)'}`,
          }}
        >
          {task.done && <span className="text-white text-xs font-bold">✓</span>}
        </button>

        <div className="flex-1 min-w-0">
          <p className={`text-text-bright font-medium ${task.done ? 'line-through text-text-dim' : ''}`}>{task.title}</p>
          <div className="flex items-center gap-2 mt-0.5">
            {task.priority >= 3 && (
              <span className="text-accent-red text-[11px] font-medium">High Priority</span>
            )}
            {start && <span className="text-[11px] text-text-dim">Starts: {formatDate(start, timezone, { month: 'short', day: 'numeric' })}</span>}
            {due && (
              <span className={`text-[11px] ${due.overdue ? 'text-accent-red font-medium' : 'text-text-dim'}`}>
                {due.overdue ? 'Overdue: ' : 'Due: '}{due.text}
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
