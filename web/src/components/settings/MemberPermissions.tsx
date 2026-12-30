import { api, type FamilyMember } from '../../api/client';
import { updateQueryData, invalidateQuery, useQuery } from '../../lib/query';
import { toastError } from '../../lib/toast';
import { LoadError } from '../ui/States';

interface Choice { permission: string; allowed: boolean; default: boolean }

const LABELS: Record<string, string> = {
  'calendar.view': 'See the calendar',
  'calendar.edit': 'Add and change events',
  'cameras.view': 'See the cameras',
  'smart.view': 'See the Smart home page',
  'smart.control': 'Switch lights and devices',
  'music.view': 'See music',
  'music.control': 'Play and pause music',
  'sanders_cash.view': 'See cash balances',
  'sanders_cash.award': 'Give and take cash',
  'rewards.view': 'See the reward store',
  'rewards.redeem': 'Ask for rewards',
  'rewards.manage': 'Edit the reward store',
  'rewards.resolve': 'Approve rewards',
  'chores.view': 'See chores',
  'chores.complete': 'Check off chores',
  'chores.manage': 'Add and edit chores',
  'tasks.view': 'See tasks',
  'tasks.complete': 'Check off tasks',
  'tasks.manage': 'Add and edit tasks',
  'notes.view': 'See their notes',
  'notes.edit': 'Write notes',
  'countdowns.view': 'See countdowns and timers',
  'countdowns.manage': 'Set countdowns and timers',
};

export function MemberPermissions({ member }: { member: FamilyMember }) {
  const path = `/api/family/${member.id}/permissions`;
  const { data: choices, error, refetch } = useQuery<Choice[]>(path, () => api.get(path));

  const change = async (choice: Choice, allowed: boolean) => {
    updateQueryData<Choice[]>(path, (current) => current.map((item) => (item.permission === choice.permission ? { ...item, allowed } : item)));
    try {
      await api.put(path, { permission: choice.permission, allowed });
    } catch (err) {
      toastError(err, 'Could not save this change.');
    }
    invalidateQuery(path);
  };

  const changed = choices?.filter((choice) => choice.allowed !== choice.default).length ?? 0;
  return (
    <details className="hz-details rounded-xl bg-panel-raised px-4">
      <summary>What {member.name} can do{changed > 0 && ` · ${changed} changed`}</summary>
      {error && <LoadError what="permissions" onRetry={refetch} />}
      <ul className="pb-3">
        {choices?.map((choice) => (
          <li key={choice.permission}>
            <label className="flex min-h-11 cursor-pointer items-center gap-3">
              <input type="checkbox" className="size-5 accent-brand" checked={choice.allowed} onChange={(event) => void change(choice, event.target.checked)} />
              <span className="flex-1">{LABELS[choice.permission] ?? choice.permission}</span>
              {choice.allowed !== choice.default && <small className="text-ink-muted">usually {choice.default ? 'on' : 'off'}</small>}
            </label>
          </li>
        ))}
      </ul>
      <p className="pb-3 text-xs text-ink-muted">Changes save right away and show after {member.name} reloads.</p>
    </details>
  );
}
