import { MoneyInput } from '../components/ui/MoneyInput';
import { display } from '../lib/display';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Redemption, type Reward } from '../api/client';
import { RewardRequests } from '../components/sanders-cash/RewardRequests';
import { refreshCash, useCanActFor, useCash } from '../components/sanders-cash/useCash';
import { Avatar } from '../components/ui/Avatar';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { Dialog } from '../components/ui/Dialog';
import { Select } from '../components/ui/Select';
import { EmptyState, LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { formatMoney, parseMoney } from '../lib/money';
import { useQuery } from '../lib/query';
import { toast, toastError } from '../lib/toast';

const CATEGORIES: Record<string, { label: string; icon: string }> = {
  screen_time: { label: 'Screen time', icon: '📺' },
  toys: { label: 'Toys', icon: '🧸' },
  experiences: { label: 'Experiences', icon: '🎢' },
  treats: { label: 'Treats', icon: '🍦' },
  other: { label: 'Other', icon: '🎁' },
};
const REWARDS = '/api/rewards?active=true';

export function RewardStore() {
  const { user, hasPermission } = useAuth();
  const currencyName = useCurrencyName();
  const canActFor = useCanActFor();
  const [params, setParams] = useSearchParams();
  const { data: rewards, error, loading, refetch } = useQuery<Reward[]>(REWARDS, () => api.get(REWARDS));
  const { kids, requests } = useCash();
  const [asking, setAsking] = useState<Reward | null>(null);
  const [editing, setEditing] = useState<Reward | 'new' | null>(null);
  const isKid = user?.role === 'kid';
  const canManage = hasPermission('rewards.manage');
  const canApprove = hasPermission('rewards.resolve');
  const canAsk = hasPermission('rewards.redeem');
  const wanted = isKid ? user.memberId : params.get('kid');
  const kid = kids.find((item) => item.account.memberId === wanted) ?? (kids.length === 1 && !isKid ? kids[0] : undefined);
  const mine = requests.filter((request) => request.memberId === kid?.account.memberId);
  const promised = mine.reduce((sum, request) => sum + request.rewardCost, 0);
  const available = (kid?.account.balance ?? 0) - promised;
  const sorted = [...(rewards ?? [])].sort((a, b) => a.cost - b.cost);

  const saveFor = async (reward: Reward) => {
    if (!kid) return;
    try {
      await api.post('/api/sanders-cash/goals', { memberId: kid.account.memberId, name: reward.name, emoji: CATEGORIES[reward.category]?.icon ?? '🎁', target: reward.cost });
      toast(`${kid.account.memberName} is saving for ${reward.name}`, 'success');
      refreshCash();
    } catch (err) {
      toastError(err, 'Could not add this goal.');
    }
  };

  return (
    <div className="space-y-4 px-[var(--page-gutter)] py-3">
      <Link to="/sanders-cash" className="inline-flex min-h-11 items-center text-sm text-brand-soft">← {currencyName}</Link>
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">Reward store</h1>
        {canManage && <button type="button" className="hz-button hz-button--primary" onClick={() => setEditing('new')}>+ Add reward</button>}
      </header>

      {!isKid && kids.length > 1 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Who is shopping">
          {!kid && <p className="me-2 text-ink-muted">Who is shopping?</p>}
          {kids.map(({ account, member }) => (
            <button key={account.memberId} type="button" className="hz-person" aria-pressed={account.memberId === kid?.account.memberId} onClick={() => setParams({ kid: account.memberId }, { replace: true })}>
              <Avatar name={account.memberName} color={account.memberColor} photo={member?.avatarUrl} size={32} />{account.memberName}<span className="text-positive">{formatMoney(account.balance)}</span>
            </button>
          ))}
        </div>
      )}
      {kid && <p className="text-lg">{isKid ? 'You have' : `${kid.account.memberName} has`} <b className="text-positive">{formatMoney(available)}</b> to spend{promised > 0 && <span className="text-sm text-ink-muted"> · {formatMoney(promised)} waiting for approval</span>}</p>}

      <RewardRequests requests={canApprove ? requests : mine} />
      {error && <LoadError what="rewards" shown={rewards !== undefined} onRetry={refetch} />}
      {loading && <LoadingRows label="Loading rewards" />}
      {rewards?.length === 0 && (
        <EmptyState icon="🎁" title="The store is empty">{canManage ? 'Add something worth saving for: a movie night, a treat, an extra hour up.' : 'Ask a parent to add some rewards.'}</EmptyState>
      )}

      <ul className="hz-rewards">
        {sorted.map((reward) => {
          const category = CATEGORIES[reward.category];
          const short = reward.cost - available;
          const saving = kid?.goals.some((goal) => goal.name === reward.name);
          const waiting = mine.some((request: Redemption) => request.rewardId === reward.id);
          return (
            <li key={reward.id} className="hz-card">
              <div className="flex items-start gap-3">
                {reward.imageUrl ? <img src={reward.imageUrl} alt="" className="size-14 rounded-control object-cover" /> : <span aria-hidden="true" className="text-4xl">{category?.icon ?? '🎁'}</span>}
                <div className="min-w-0 flex-1">
                  <h2>{reward.name}</h2>
                  <p className="font-bold text-warning">{formatMoney(reward.cost)}</p>
                </div>
                {canManage && <button type="button" className="hz-more" aria-label={`Edit ${reward.name}`} onClick={() => setEditing(reward)}>⋯</button>}
              </div>
              {reward.description && <p className="text-sm text-ink-muted">{reward.description}</p>}
              <div className="mt-auto">
                {!kid ? null : waiting ? <p className="hz-chip">Waiting for a parent</p>
                  : short <= 0 ? canAsk && <button type="button" className="hz-button hz-button--primary w-full" onClick={() => setAsking(reward)}>{canApprove ? `Get it for ${kid.account.memberName}` : 'Ask for this'}</button>
                  : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-sm text-ink-muted">{formatMoney(short)} more needed</p>
                      {saving ? <span className="hz-chip">🎯 Saving for this</span> : canActFor(kid.account.memberId) && <button type="button" className="hz-button" onClick={() => saveFor(reward)}>🎯 Save for it</button>}
                    </div>
                  )}
              </div>
            </li>
          );
        })}
      </ul>

      {asking && kid && (
        <ConfirmDialog
          title={`${asking.name} for ${formatMoney(asking.cost)}?`}
          message={canApprove
            ? `${kid.account.memberName} will have ${formatMoney(kid.account.balance - asking.cost)} left.`
            : `A parent has to say yes first. Nothing is spent until then.`}
          action={canApprove ? 'Buy it' : 'Ask a parent'}
          onConfirm={async () => {
            await api.post('/api/rewards/redeem', { rewardId: asking.id, memberId: kid.account.memberId, approve: canApprove });
            toast(canApprove ? `${kid.account.memberName} gets ${asking.name}! 🎉` : 'Asked! A parent will see it on the Cash page.', 'success');
            refreshCash();
          }}
          onClose={() => setAsking(null)}
        />
      )}
      {editing && <RewardForm reward={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function RewardForm({ reward, onClose }: { reward?: Reward; onClose: () => void }) {
  const [name, setName] = useState(reward?.name ?? '');
  const [description, setDescription] = useState(reward?.description ?? '');
  const [cost, setCost] = useState(reward ? (reward.cost / 100).toFixed(2) : '');
  const [category, setCategory] = useState(reward?.category || 'other');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const run = async (work: () => Promise<unknown>) => {
    setSaving(true);
    setError('');
    try {
      await work();
      refreshCash();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save this reward.');
      setSaving(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const body = { name: name.trim(), description: description.trim(), cost: parseMoney(cost), category };
    void run(() => (reward ? api.put(`/api/rewards/${reward.id}`, body) : api.post('/api/rewards', body)));
  };
  return (
    <Dialog keepsTyping title={reward ? 'Edit reward' : 'New reward'} onClose={onClose}>
      <form className="space-y-4" onSubmit={submit}>
        <label className="hz-field">Name<input className="hz-input" value={name} maxLength={80} placeholder="Movie night" onChange={(event) => setName(event.target.value)} /></label>
        <label className="hz-field">Details (optional)<input className="hz-input" value={description} maxLength={200} onChange={(event) => setDescription(event.target.value)} /></label>
        <div className="grid grid-cols-2 gap-3">
          <label className="hz-field">Price ({display().currencySymbol})<MoneyInput className="hz-input" value={cost} onChange={(event) => setCost(event.target.value)} /></label>
          <div className="hz-field"><span>Kind</span>
            <Select aria-label="Kind" value={category} onValueChange={setCategory} className="hz-input">
              {Object.entries(CATEGORIES).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
            </Select>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-negative">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" className="hz-button hz-button--primary" disabled={saving || !name.trim() || parseMoney(cost) <= 0}>Save</button>
          <button type="button" className="hz-button" onClick={onClose}>Cancel</button>
          {reward && <button type="button" className="hz-button hz-button--danger ms-auto" disabled={saving} onClick={() => (confirming ? void run(() => api.delete(`/api/rewards/${reward.id}`)) : setConfirming(true))}>{confirming ? 'Tap again to remove' : 'Remove'}</button>}
        </div>
      </form>
    </Dialog>
  );
}
