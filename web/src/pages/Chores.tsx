import { comparePeople } from '../lib/people';
import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type CheckOffResult, type ChoreTemplate, type FamilyMember } from '../api/client';
import { ChoreForm } from '../components/chores/ChoreForm';
import { KidBoard, type KidChore } from '../components/chores/KidBoard';
import { useActivity } from '../hooks/useActivity';
import { Celebration } from '../components/ui/Celebration';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Dialog } from '../components/ui/Dialog';
import { EmptyState, LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { formatMoney } from '../lib/money';
import { invalidateQueriesWithPrefix, updateQueryData, useQuery } from '../lib/query';
import { addDaysInTimezone, formatDate, fromDateKey, getDateKey, useTimezone } from '../lib/timezone';
import { toast, toastError } from '../lib/toast';

const byTitle = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function Chores() {
  const { user, hasPermission } = useAuth();
  const timezone = useTimezone();
  const currencyName = useCurrencyName();
  const today = getDateKey(new Date(), timezone);
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [hideDone, setHideDone] = useState(false);
  const [editing, setEditing] = useState<ChoreTemplate | 'new' | null>(null);
  const [removing, setRemoving] = useState<ChoreTemplate | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<number>>(new Set());
  const [celebrating, setCelebrating] = useState(false);
  const stopCelebrating = useCallback(() => setCelebrating(false), [setCelebrating]);

  const dayKey = selectedDay ?? today;
  const preview = dayKey !== today;
  const day = fromDateKey(dayKey, timezone);
  const correcting = dayKey < today && (user?.role === 'admin' || user?.role === 'parent')
    && dayKey >= getDateKey(addDaysInTimezone(fromDateKey(today, timezone), -14, timezone), timezone);
  const canManage = user?.role !== 'kiosk' && hasPermission('chores.manage');
  const path = `/api/chore-templates?date=${dayKey}`;
  const { data: chores, error, refetch } = useQuery<ChoreTemplate[]>(path, () => api.get(path), { refetchInterval: 60_000 });
  const { data: members } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const { data: activity = [] } = useActivity('chore');

  const moveDay = (days: number) => {
    const next = getDateKey(addDaysInTimezone(day, days, timezone), timezone);
    setSelectedDay(next === today ? null : next);
    setEditing(null);
  };

  const kids = (members ?? [])
    .filter((member) => member.role === 'kid' && member.choresEnabled !== false)
    .sort(comparePeople(user?.memberId));
  const names = new Map(kids.map((kid) => [kid.id, kid.name]));
  const ordered = [...(chores ?? [])].sort((a, b) => byTitle.compare(a.title, b.title) || a.id.localeCompare(b.id));
  const boards = kids.map((kid) => ({
    kid,
    chores: ordered.filter((chore) => chore.assignedMembers.includes(kid.id)).map((chore): KidChore => {
      const task = chore.tasks?.find((item) => item.memberId === kid.id);
      return {
        chore,
        taskId: task?.vikunjaTaskId,
        done: task?.done ?? false,
        sharedWith: chore.assignedMembers.filter((id) => id !== kid.id).flatMap((id) => names.get(id) ?? []),
      };
    }),
  // Boards with something to do come first, so a wall shows no empty rows of cards.
  })).sort((a, b) => Number(b.chores.length > 0) - Number(a.chores.length > 0));

  const toggle = async (kid: FamilyMember, items: KidChore[], item: KidChore) => {
    const taskId = item.taskId;
    if (!taskId || busy.has(taskId)) return;
    const done = !item.done;
    const show = (value: boolean) => updateQueryData<ChoreTemplate[]>(path, (list) => list.map((chore) => (
      chore.tasks?.some((task) => task.vikunjaTaskId === taskId)
        ? { ...chore, tasks: chore.tasks.map((task) => (task.vikunjaTaskId === taskId ? { ...task, done: value } : task)) }
        : chore
    )));
    setBusy((current) => new Set(current).add(taskId));
    show(done);
    try {
      const result = await api.post<CheckOffResult>(`/api/tasks/${taskId}/${done ? 'complete' : 'uncomplete'}`, correcting ? { date: dayKey } : {});
      if (result.payout) toast(`${kid.name} earned ${formatMoney(result.payout.amount)}. Balance ${formatMoney(result.payout.balance)}`, 'success');
      if (result.payoutFailed) toast(`${item.chore.title} is done, but the reward was not added. Ask a parent to add it.`, 'error');
      if (!correcting && done && items.every((other) => other.done || other.taskId === taskId)) setCelebrating(true);
    } catch (err) {
      show(!done);
      toastError(err, 'Could not save that. Try again.');
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(taskId);
        return next;
      });
      for (const prefix of ['/api/chore-templates', '/api/dashboard', '/api/activity']) invalidateQueriesWithPrefix(prefix);
    }
  };

  const readOnlyReason = (kid: FamilyMember) => {
    if (preview && !correcting) return dayKey < today ? (user?.role === 'admin' || user?.role === 'parent' ? 'Only the last 14 days can be corrected.' : 'An adult can correct this day.') : 'You can check these off on the day.';
    if (!hasPermission('chores.complete') || (user?.role === 'kid' && user.memberId !== kid.id)) return `Only ${kid.name} or a parent can check these off.`;
    return '';
  };
  const closeForm = () => setEditing(null);
  const loading = !error && (!chores || !members);

  return (
    <div className="space-y-4 px-[var(--page-gutter)] py-3">
      {celebrating && <Celebration onDone={stopCelebrating} />}
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Chores</h1>
        <div className="flex flex-wrap gap-2">
          <Link to="/chores/activity" className="hz-button">History</Link>
          {canManage && <Link to="/chores/manage" className="hz-button">Manage</Link>}
          {canManage && <button type="button" className="hz-button hz-button--primary" onClick={() => setEditing('new')}>+ Add chore</button>}
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-1" role="group" aria-label="Choose a day">
          <button type="button" className="hz-button hz-button--square" aria-label="Previous day" onClick={() => moveDay(-1)}>‹</button>
          <p aria-live="polite" className="min-w-28 text-center font-semibold text-ink">{preview ? formatDate(day, timezone, { weekday: 'short', month: 'short', day: 'numeric' }) : 'Today'}</p>
          <button type="button" className="hz-button hz-button--square" aria-label="Next day" onClick={() => moveDay(1)}>›</button>
          {preview && <button type="button" className="hz-button" onClick={() => setSelectedDay(null)}>Back to today</button>}
        </div>
        <button type="button" className="hz-button ms-auto" aria-pressed={hideDone} onClick={() => setHideDone((value) => !value)}>Hide finished</button>
      </div>

      {correcting && chores && chores.length > 0 && <p className="text-sm text-ink-muted">This day is over. Ticking a chore corrects the history, the streak and the reward.</p>}

      {error && <LoadError what="chores" shown={chores !== undefined} onRetry={refetch} />}
      {loading && <LoadingRows label="Loading chores" />}
      {!loading && kids.length === 0 && (
        <EmptyState icon="🧒" title="No kids are using chores yet">
          {hasPermission('family.manage') ? <Link to="/settings" className="hz-button hz-button--primary mt-3">Set up family members</Link> : 'A parent can turn chores on in Settings.'}
        </EmptyState>
      )}
      {!loading && !error && kids.length > 0 && chores?.length === 0 && (
        <EmptyState icon={preview ? '🗓️' : '🌤️'} title={preview ? 'No chores on this day' : 'No chores today'}>
          {canManage && !preview && <button type="button" className="hz-button hz-button--primary mt-3" onClick={() => setEditing('new')}>Add the first one</button>}
        </EmptyState>
      )}
      {chores && chores.length > 0 && (
        <div className="hz-boards">
          {boards.map((board) => (
            <KidBoard
              key={board.kid.id}
              kid={board.kid}
              chores={board.chores}
              hideDone={hideDone}
              activity={activity}
              today={today}
              readOnly={readOnlyReason(board.kid)}
              busy={busy}
              onToggle={(item) => toggle(board.kid, board.chores, item)}
              onEdit={canManage && !preview ? setEditing : undefined}
            />
          ))}
        </div>
      )}

      {editing && (
        <Dialog keepsTyping title={editing === 'new' ? 'New chore' : 'Edit chore'} onClose={closeForm}>
          <ChoreForm
            kids={kids}
            pausedKids={(members ?? []).filter((member) => member.role === 'kid' && member.choresEnabled === false)}
            editingTemplate={editing === 'new' ? undefined : editing}
            currencyName={currencyName}
            onSave={() => { closeForm(); invalidateQueriesWithPrefix('/api/chore-templates'); toast('Chore saved', 'success'); }}
            onCancel={closeForm}
            onDelete={editing === 'new' ? undefined : () => { setRemoving(editing); closeForm(); }}
          />
        </Dialog>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.title}?`}
          message="It disappears for everyone it is assigned to. Cash already earned stays."
          action="Remove chore"
          danger
          onConfirm={async () => {
            await api.delete(`/api/chore-templates/${removing.id}`);
            invalidateQueriesWithPrefix('/api/chore-templates');
          }}
          onClose={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
