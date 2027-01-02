import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, memberTasksPath, type ActivityDay, type FamilyMember, type VikunjaTaskSimple } from '../api/client';
import { BoardsHeader, DayPicker } from '../components/chores/BoardsHeader';
import { PersonBoard } from '../components/chores/PersonBoard';
import { Avatar } from '../components/ui/Avatar';
import { Celebration } from '../components/ui/Celebration';
import { FormDialog } from '../components/ui/FormDialog';
import { Select } from '../components/ui/Select';
import { LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useActivity } from '../hooks/useActivity';
import { useToday } from '../hooks/useNow';
import { tasksOn } from '../lib/dayTasks';
import { comparePeople } from '../lib/people';
import { invalidateQueriesWithPrefix, updateQueryData, useQuery } from '../lib/query';
import { taskDateKey } from '../lib/taskDates';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../lib/timezone';
import { toast, toastError } from '../lib/toast';

/** The adults' side of Chores: a board for each of them. */
export function Tasks() {
  const { user, hasPermission } = useAuth();
  const timezone = useTimezone();
  const today = useToday();
  const [params] = useSearchParams();
  // Nothing picked means today, also after midnight and once the family's timezone is known.
  const [picked, setPicked] = useState<string | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [editing, setEditing] = useState<VikunjaTaskSimple | null>(null);
  const [adding, setAdding] = useState(false);
  const [celebrating, setCelebrating] = useState(false);
  const stopCelebrating = useCallback(() => setCelebrating(false), []);
  const { data: members, error: familyError, refetch: reloadFamily } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const { data: activity = [] } = useActivity('task');
  const canManage = hasPermission('tasks.manage');
  const day = picked && picked > today ? picked : today;
  const adults = (members ?? [])
    .filter((member) => member.role === 'admin' || member.role === 'parent')
    .sort(comparePeople(params.get('memberId') ?? user?.memberId));
  const withList = adults.filter((member) => member.vikunjaProjectId);

  return (
    <div className="boards-page">
      {celebrating && <Celebration onDone={stopCelebrating} />}
      <BoardsHeader side="adults" actions={(
        <>
          <Link to="/tasks/activity" className="hz-button">History</Link>
          {canManage && withList.length > 0 && <button type="button" className="hz-button hz-button--primary" onClick={() => setAdding(true)}>+ Add task</button>}
        </>
      )} />
      <DayPicker day={day} today={today} earliest={today} hideDone={hideDone} onDay={setPicked} onHideDone={setHideDone} />

      {familyError && <LoadError what="your family" shown={members !== undefined} onRetry={reloadFamily} />}
      {!members && !familyError && <LoadingRows label="Loading tasks" />}
      <div className="chore-boards">
        {adults.map((person) => (
          <AdultBoard
            key={person.id}
            person={person}
            day={day}
            today={today}
            timezone={timezone}
            hideDone={hideDone}
            activity={activity}
            canComplete={hasPermission('tasks.complete')}
            onEdit={canManage ? setEditing : undefined}
            onAllDone={() => setCelebrating(true)}
          />
        ))}
      </div>

      {adding && <AddTask people={withList} today={today} onClose={() => setAdding(false)} onSaved={refreshTasks} />}
      {editing && <EditTask task={editing} timezone={timezone} onClose={() => setEditing(null)} onSaved={refreshTasks} />}
    </div>
  );
}

function refreshTasks() {
  for (const prefix of ['/api/tasks', '/api/activity', '/api/dashboard']) invalidateQueriesWithPrefix(prefix);
}

function AdultBoard({ person, day, today, timezone, hideDone, activity, canComplete, onEdit, onAllDone }: {
  person: FamilyMember;
  day: string;
  today: string;
  timezone: string;
  hideDone: boolean;
  activity: ActivityDay[];
  canComplete: boolean;
  onEdit?: (task: VikunjaTaskSimple) => void;
  onAllDone: () => void;
}) {
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const path = memberTasksPath(person.id);
  const { data: tasks, error, refetch } = useQuery<VikunjaTaskSimple[]>(path, () => api.get(path), { enabled: Boolean(person.vikunjaProjectId), refetchInterval: 60_000 });
  const { due, anytime, later, finished } = tasksOn(tasks ?? [], day, today, (moment) => taskDateKey(moment, timezone));
  const done = due.filter((task) => task.done).length;
  const shown = hideDone ? due.filter((task) => !task.done) : due;
  const preview = day !== today;

  const toggle = async (task: VikunjaTaskSimple) => {
    if (busy.has(task.id)) return;
    const show = (value: boolean) => updateQueryData<VikunjaTaskSimple[]>(path, (list) => list.map((item) => (item.id === task.id ? { ...item, done: value, doneOn: value ? today : undefined } : item)));
    setBusy((current) => new Set(current).add(task.id));
    show(!task.done);
    try {
      await api.post(`/api/tasks/${task.id}/${task.done ? 'uncomplete' : 'complete'}`, {});
      if (!task.done && due.some((other) => other.id === task.id) && due.every((other) => other.done || other.id === task.id)) onAllDone();
    } catch (err) {
      show(task.done);
      toastError(err, 'Could not save that. Try again.');
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(task.id);
        return next;
      });
      refreshTasks();
    }
  };

  const list = (items: VikunjaTaskSimple[]) => (
    <ul>
      {items.map((task) => (
        <TaskRow key={task.id} task={task} today={today} disabled={!canComplete || preview || busy.has(task.id)} onToggle={() => toggle(task)} onEdit={onEdit && !preview ? () => onEdit(task) : undefined} />
      ))}
    </ul>
  );

  return (
    <PersonBoard
      person={person}
      label={`${person.name}'s tasks`}
      done={done}
      total={due.length}
      activity={activity}
      today={today}
      note={preview && due.length > 0 ? 'You can check these off on the day.' : undefined}
      entries={shown.length + anytime.length + later.length}
    >
      {!person.vikunjaProjectId && <p className="text-sm text-ink-muted">This list is being made. If this stays, check that Vikunja is reachable.</p>}
      {error && <LoadError what="tasks" shown={tasks !== undefined} onRetry={refetch} />}
      {person.vikunjaProjectId && !tasks && !error && <LoadingRows label="Loading tasks" />}
      {shown.length > 0 && list(shown)}
      {hideDone && due.length > 0 && !shown.length && <p className="text-sm text-ink-muted">Finished tasks are hidden.</p>}
      {anytime.length > 0 && <><h3>Anytime</h3>{list(anytime)}</>}
      {later.length > 0 && <details className="hz-details"><summary>Coming up ({later.length})</summary>{list(later)}</details>}
      {finished.length > 0 && !hideDone && <details className="hz-details"><summary>Done before ({finished.length})</summary>{list(finished.slice(0, 50))}</details>}
    </PersonBoard>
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
    <li data-overdue={Boolean(due && due < today && !task.done)}>
      <button type="button" role="checkbox" aria-checked={task.done} className="hz-check" disabled={disabled} onClick={onToggle}>
        <span aria-hidden="true" className="hz-check-mark">✓</span>
        <span className="hz-check-copy"><b>{task.title}</b>{notes.length > 0 && <small>{notes.join(' · ')}</small>}</span>
      </button>
      {onEdit && <button type="button" className="hz-more" aria-label={`Edit ${task.title}`} onClick={onEdit}>⋯</button>}
    </li>
  );
}

function AddTask({ people, today, onClose, onSaved }: { people: FamilyMember[]; today: string; onClose: () => void; onSaved: () => void }) {
  const { user } = useAuth();
  const timezone = useTimezone();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(today);
  const [start, setStart] = useState('');
  const [repeat, setRepeat] = useState('none');
  const tomorrow = getDateKey(addDaysInTimezone(fromDateKey(today, timezone), 1, timezone), timezone);
  const options = [{ label: 'Today', value: today }, { label: 'Tomorrow', value: tomorrow }, { label: 'Anytime', value: '' }];
  const [personId, setPersonId] = useState((people.find((one) => one.id === user?.memberId) ?? people[0]).id);
  const person = people.find((one) => one.id === personId) ?? people[0];
  const mine = person.id === user?.memberId;
  const save = async () => {
    await api.post('/api/tasks', { title: title.trim(), startDate: start || undefined, dueDate: due || undefined, repeat, memberId: person.id });
    toast(mine ? 'Task added' : `Added to ${person.name}'s tasks`, 'success');
    onSaved();
  };
  return (
    <FormDialog title="Add a task" action="Add task" canSave={Boolean(title.trim())} save={save} onClose={onClose}>
      <label className="hz-field">Task<input className="hz-input" required value={title} maxLength={250} onChange={(event) => setTitle(event.target.value)} /></label>
      {people.length > 1 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Whose task">
          {people.map((one) => (
            <button key={one.id} type="button" className="hz-person" aria-pressed={one.id === person.id} onClick={() => setPersonId(one.id)}>
              <Avatar name={one.name} color={one.color} photo={one.avatarUrl} size={32} />{one.name}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2" role="group" aria-label="When">
        {options.map((option) => <button key={option.label} type="button" className="hz-button" aria-pressed={due === option.value} onClick={() => setDue(option.value)}>{option.label}</button>)}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="hz-field">Due<input type="date" className="hz-input" value={due} min={start || undefined} onChange={(event) => setDue(event.target.value)} /></label>
        <label className="hz-field">Starts<input type="date" className="hz-input" value={start} max={due || undefined} onChange={(event) => setStart(event.target.value)} /></label>
        <div className="hz-field"><span>Repeats</span><RepeatSelect value={repeat} onChange={setRepeat} /></div>
      </div>
    </FormDialog>
  );
}

function EditTask({ task, timezone, onClose, onSaved }: { task: VikunjaTaskSimple; timezone: string; onClose: () => void; onSaved: () => void }) {
  const originalDue = taskDateKey(task.dueDate, timezone) ?? '';
  const [title, setTitle] = useState(task.title);
  const [due, setDue] = useState(originalDue);
  const originalRepeat = task.repeat ?? 'none';
  const [repeat, setRepeat] = useState(originalRepeat);
  const save = async () => {
    await api.put(`/api/tasks/${task.id}`, { title: title.trim(), ...(due !== originalDue && { dueDate: due }), ...(repeat !== originalRepeat && { repeat }) });
    onSaved();
  };
  return (
    <FormDialog
      title="Edit task"
      canSave={Boolean(title.trim())}
      save={save}
      remove={{ action: 'Delete', title: `Delete ${task.title}?`, message: task.recurring ? 'It does not come back, also not on its next days. It cannot be undone.' : 'It cannot be undone.', run: async () => { await api.delete(`/api/tasks/${task.id}`); onSaved(); } }}
      onClose={onClose}
    >
      <label className="hz-field">Task<input className="hz-input" required value={title} maxLength={250} onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="hz-field">Due<input type="date" className="hz-input" value={due} onChange={(event) => setDue(event.target.value)} /></label>
      <div className="hz-field"><span>Repeats</span><RepeatSelect value={repeat} onChange={setRepeat} /></div>
      {task.recurring && <p className="text-ink-muted">This task repeats. A new due date moves the next one and keeps the schedule.</p>}
    </FormDialog>
  );
}
