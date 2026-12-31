import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type CashGoal, type TransactionWithNames } from '../api/client';
import { AwardModal } from '../components/sanders-cash/AwardModal';
import { EarningsBars } from '../components/sanders-cash/EarningsBars';
import { GoalDialog, GoalProgress } from '../components/sanders-cash/Goals';
import { PhotoViewer } from '../components/sanders-cash/PhotoViewer';
import { RewardRequests } from '../components/sanders-cash/RewardRequests';
import { getPhotos } from '../lib/transactionPhotos';
import { TransactionDialog } from '../components/sanders-cash/TransactionDialog';
import { refreshCash, useCanActFor, useCash } from '../components/sanders-cash/useCash';
import { Avatar } from '../components/ui/Avatar';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { EmptyState, LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { formatMoney, signedMoney } from '../lib/money';
import { ageOn } from '../lib/people';
import { useQuery } from '../lib/query';
import { useToday } from '../hooks/useNow';
import { formatDate, getDateKey, useTimezone } from '../lib/timezone';

type View = 'all' | 'earned' | 'spent' | 'photos';
const VIEWS: { id: View; label: string }[] = [{ id: 'all', label: 'Everything' }, { id: 'earned', label: 'Earned' }, { id: 'spent', label: 'Spent' }, { id: 'photos', label: 'Photos' }];

export function SandersCashKid() {
  const { memberId } = useParams<{ memberId: string }>();
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const today = useToday();
  const currencyName = useCurrencyName();
  const canAct = useCanActFor()(memberId ?? '');
  const canAward = hasPermission('sanders_cash.award');
  const { kids, requests, loading, error, refetch } = useCash();
  const kid = kids.find((item) => item.account.memberId === memberId);
  const historyPath = kid ? `/api/sanders-cash/transactions/${kid.account.id}?limit=500` : null;
  const history = useQuery<TransactionWithNames[]>(historyPath, () => api.get(historyPath!));
  const [view, setView] = useState<View>('all');
  const [selected, setSelected] = useState<TransactionWithNames | null>(null);
  const [photo, setPhoto] = useState<number | null>(null);
  const [awarding, setAwarding] = useState(false);
  const [addingGoal, setAddingGoal] = useState(false);
  const [removingGoal, setRemovingGoal] = useState<CashGoal | null>(null);

  const back = <Link to="/sanders-cash" className="inline-flex min-h-11 items-center text-sm text-brand-soft">← {currencyName}</Link>;
  if (!kid) {
    return (
      <div className="space-y-4 px-[var(--page-gutter)] py-3">
        {back}
        {error ? <LoadError what="this account" onRetry={refetch} /> : loading ? <LoadingRows label="Loading account" /> : <EmptyState icon="🐷" title="This account is not available" />}
      </div>
    );
  }

  const { account, member, goals, insight } = kid;
  const age = ageOn(member?.birthday, today);
  const transactions = history.data ?? [];
  const photos = transactions.flatMap((item) => getPhotos(item).map((url) => ({ url, reason: item.reason })));
  const shown = transactions.filter((item) => (view === 'earned' ? item.amount > 0 : view === 'spent' ? item.amount < 0 : true));
  const days = new Map<string, TransactionWithNames[]>();
  for (const item of shown) {
    const key = getDateKey(item.createdAt, timezone);
    days.set(key, [...(days.get(key) ?? []), item]);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-[var(--page-gutter)] py-3">
      {back}
      <header className="horizon-page-header flex flex-wrap items-center gap-4">
        <Avatar name={account.memberName} color={account.memberColor} photo={member?.avatarUrl} size={88} />
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-bold">{account.memberName}</h1>
          {age !== null && <p className="text-sm text-ink-muted">Age {age}</p>}
          <p className="text-3xl font-bold tabular-nums text-positive">{formatMoney(account.balance)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {hasPermission('rewards.view') && <Link to={`/sanders-cash/store?kid=${encodeURIComponent(account.memberId)}`} className="hz-button">🎁 Reward store</Link>}
          {canAward && <button type="button" className="hz-button hz-button--primary" onClick={() => setAwarding(true)}>Give or take cash</button>}
        </div>
      </header>

      <RewardRequests requests={requests.filter((request) => request.memberId === memberId)} />

      <div className="grid gap-4 md:grid-cols-2">
        <section className="hz-card space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-semibold">Saving for</h2>
            {canAct && <button type="button" className="hz-button" onClick={() => setAddingGoal(true)}>+ Goal</button>}
          </div>
          {goals.length === 0 && <p className="text-sm text-ink-muted">No goals yet. A goal shows how close the balance is to something special.</p>}
          {goals.map((goal) => (
            <div key={goal.id} className="flex items-center gap-1">
              <div className="min-w-0 flex-1"><GoalProgress goal={goal} balance={account.balance} /></div>
              {canAct && <button type="button" className="hz-more" aria-label={`Remove goal ${goal.name}`} onClick={() => setRemovingGoal(goal)}>×</button>}
            </div>
          ))}
        </section>
        {insight && (
          <section className="hz-card space-y-3">
            <h2 className="font-semibold">Earned each week</h2>
            <EarningsBars weeks={insight.weeklyEarned} large />
            <p className="text-sm text-ink-muted">
              {formatMoney(insight.earnedThisWeek)} earned and {formatMoney(insight.spentThisWeek)} spent in 7 days · {formatMoney(insight.lifetime)} earned in all
              {insight.choreStreak >= 2 && ` · 🔥 ${insight.choreStreak} chore days in a row`}
            </p>
          </section>
        )}
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show">
          <h2 className="me-2 font-semibold">History</h2>
          {VIEWS.map(({ id, label }) => <button key={id} type="button" className="hz-button" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}
        </div>
        {history.error && <LoadError what="the history" onRetry={history.refetch} />}
        {view === 'photos' ? (
          photos.length === 0 ? <p className="text-ink-muted">No photos yet.</p> : (
            <div className="grid grid-cols-3 gap-2 md:grid-cols-6">
              {photos.map((item, index) => <button key={item.url + index} type="button" className="aspect-square overflow-hidden rounded-card" onClick={() => setPhoto(index)}><img src={item.url} alt={item.reason} loading="lazy" className="size-full object-cover" /></button>)}
            </div>
          )
        ) : history.data && shown.length === 0 ? <p className="text-ink-muted">Nothing here yet.</p> : (
          [...days].map(([day, items]) => (
            <div key={day}>
              <h3 className="mb-1 text-sm text-ink-muted">{day === today ? 'Today' : formatDate(items[0].createdAt, timezone, { weekday: 'long', month: 'short', day: 'numeric' })}</h3>
              <ul className="space-y-1">
                {items.map((item) => (
                  <li key={item.id}>
                    <button type="button" className="hz-ledger" onClick={() => setSelected(item)}>
                      {getPhotos(item)[0] && <img src={getPhotos(item)[0]} alt="" loading="lazy" />}
                      <span className="min-w-0 flex-1"><b>{item.reason}</b>{item.awardedByName && <small>From {item.awardedByName}</small>}</span>
                      <strong className={item.amount > 0 ? 'text-positive' : 'text-negative'}>{signedMoney(item.amount)}</strong>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))
        )}
      </section>

      {awarding && <AwardModal accounts={[account]} onAwarded={refreshCash} onClose={() => setAwarding(false)} />}
      {addingGoal && <GoalDialog memberId={account.memberId} name={account.memberName} onClose={() => setAddingGoal(false)} />}
      {removingGoal && (
        <ConfirmDialog title={`Remove ${removingGoal.name}?`} message="Only the goal goes away. The cash stays." action="Remove goal"
          onConfirm={async () => { await api.delete(`/api/sanders-cash/goals/${removingGoal.id}`); refreshCash(); }} onClose={() => setRemovingGoal(null)} />
      )}
      {selected && <TransactionDialog txn={selected} canEdit={canAward} onClose={() => setSelected(null)} onUpdated={refreshCash} />}
      {photo !== null && <PhotoViewer photos={photos} startIndex={photo} onClose={() => setPhoto(null)} />}
    </div>
  );
}
