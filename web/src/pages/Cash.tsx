import type { CSSProperties } from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, REWARDS_PATH, type Reward } from '../api/client';
import { AwardModal } from '../components/cash/AwardModal';
import { EarningsBars } from '../components/cash/EarningsBars';
import { GoalDialog, GoalProgress } from '../components/cash/Goals';
import { RewardRequests } from '../components/cash/RewardRequests';
import { refreshCash, useCanActFor, useCash, type KidCash } from '../components/cash/useCash';
import { Avatar } from '../components/ui/Avatar';
import { Icon } from '../components/ui/Icon';
import { EmptyState, LoadError, LoadingRows } from '../components/ui/States';
import { useAuth } from '../contexts/AuthContext';
import { useCurrencyName } from '../hooks/useCurrencyName';
import { formatMoney } from '../lib/money';
import { useQuery } from '../lib/query';

export function Cash() {
  const { hasPermission } = useAuth();
  const currencyName = useCurrencyName();
  const canActFor = useCanActFor();
  const canAward = hasPermission('sanders_cash.award');
  const { kids, requests, loading, error, refetch } = useCash();
  const [awarding, setAwarding] = useState<KidCash[] | null>(null);
  const [addingGoal, setAddingGoal] = useState<KidCash | null>(null);
  const { data: rewards = [] } = useQuery<Reward[]>(REWARDS_PATH, () => api.get(REWARDS_PATH), { enabled: hasPermission('rewards.view') });
  const earned = kids.map((kid) => kid.insight?.earnedThisWeek ?? 0);
  const best = Math.max(0, ...earned);
  const oneBest = best > 0 && earned.filter((amount) => amount === best).length === 1;

  return (
    <div className="space-y-4 px-[var(--page-gutter)] py-3">
      <header className="horizon-page-header flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{currencyName}</h1>
        <div className="flex gap-2">
          {hasPermission('rewards.view') && <Link to="/cash/store" className="hz-button"><Icon name="gift" />Reward store</Link>}
          {canAward && kids.length > 0 && <button type="button" className="hz-button hz-button--primary" onClick={() => setAwarding(kids)}>+ Give cash</button>}
        </div>
      </header>

      <RewardRequests requests={requests} />
      {error && <LoadError what="cash accounts" shown={kids.length > 0} onRetry={refetch} />}
      {loading && <LoadingRows label="Loading cash accounts" />}
      {!loading && !error && kids.length === 0 && (
        <EmptyState icon="wallet" title="No cash accounts yet">
          {hasPermission('family.manage') ? <Link to="/settings" className="hz-button hz-button--primary mt-3">Add kids in Settings</Link> : 'A parent can turn cash on in Settings.'}
        </EmptyState>
      )}

      <div className="hz-boards">
        {kids.map((kid) => {
          const { account, member, insight, goals } = kid;
          const next = goals.find((goal) => goal.target > account.balance) ?? goals.at(-1);
          const topEarner = kids.length > 1 && oneBest && insight?.earnedThisWeek === best;
          return (
            <section key={account.memberId} className="hz-board" aria-label={account.memberName} style={{ '--person': account.memberColor } as CSSProperties}>
              <Link to={`/cash/${account.memberId}`} className="hz-cash-head">
                <Avatar name={account.memberName} color={account.memberColor} photo={member?.avatarUrl} size={64} />
                <span className="min-w-0 flex-1"><b>{account.memberName}</b><strong>{formatMoney(account.balance)}</strong></span>
                <span aria-hidden="true" className="text-2xl text-ink-faint">›</span>
              </Link>
              {insight && (
                <>
                  <div className="flex flex-wrap gap-2">
                    <span className="hz-chip">{insight.earnedThisWeek > 0 ? <><b className="text-positive">+{formatMoney(insight.earnedThisWeek)}</b> in 7 days</> : 'Nothing earned in 7 days'}</span>
                    {insight.choreStreak >= 2 && <span className="hz-chip">🔥 {insight.choreStreak} chore days in a row</span>}
                    {topEarner && <span className="hz-chip">⭐ Top earner</span>}
                  </div>
                  <EarningsBars weeks={insight.weeklyEarned} large />
                </>
              )}
              {next
                ? <GoalProgress goal={next} balance={account.balance} />
                : canActFor(account.memberId) && <button type="button" className="hz-button" onClick={() => setAddingGoal(kid)}><Icon name="target" />Set a savings goal</button>}
              {canAward && <button type="button" className="hz-button mt-auto" onClick={() => setAwarding([kid])}>Give or take cash</button>}
            </section>
          );
        })}
      </div>

      {rewards.length > 0 && (
        <section aria-labelledby="cash-store" className="space-y-3">
          <h2 id="cash-store" className="text-lg font-semibold">Reward store</h2>
          <ul className="cash-store">
            {[...rewards].sort((a, b) => a.cost - b.cost).map((reward) => <li key={reward.id}><Link to="/cash/store"><span>{reward.name}</span><span>{formatMoney(reward.cost)}</span></Link></li>)}
          </ul>
        </section>
      )}

      {awarding && <AwardModal accounts={awarding.map((kid) => kid.account)} onAwarded={refreshCash} onClose={() => setAwarding(null)} />}
      {addingGoal && <GoalDialog memberId={addingGoal.account.memberId} name={addingGoal.account.memberName} onClose={() => setAddingGoal(null)} />}
    </div>
  );
}
