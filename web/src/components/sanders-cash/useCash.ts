import { api, type AccountWithMember, type CashGoal, type CashInsight, type FamilyMember, type Redemption } from '../../api/client';
import { comparePeople } from '../../lib/people';
import { useAuth } from '../../contexts/AuthContext';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';

export interface KidCash {
  account: AccountWithMember;
  member?: FamilyMember;
  goals: CashGoal[];
  insight?: CashInsight;
}

/** Everything the Cash pages show about each kid, already matched up. */
export function useCash() {
  const { user, hasPermission } = useAuth();
  const canSeeRewards = hasPermission('rewards.view');
  const accounts = useQuery<AccountWithMember[]>('/api/sanders-cash/accounts', () => api.get('/api/sanders-cash/accounts'));
  const { data: members = [] } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const { data: goals = [] } = useQuery<CashGoal[]>('/api/sanders-cash/goals', () => api.get('/api/sanders-cash/goals'));
  const { data: insights = [] } = useQuery<CashInsight[]>('/api/sanders-cash/insights', () => api.get('/api/sanders-cash/insights'));
  const pendingPath = '/api/rewards/redemptions?status=pending';
  const { data: requests = [] } = useQuery<Redemption[]>(canSeeRewards ? pendingPath : null, () => api.get(pendingPath));
  const kids: KidCash[] = (accounts.data ?? []).map((account) => ({
    account,
    member: members.find((member) => member.id === account.memberId),
    goals: goals.filter((goal) => goal.memberId === account.memberId),
    insight: insights.find((insight) => insight.memberId === account.memberId),
  }));
  const order = comparePeople(user?.memberId);
  const person = ({ account, member }: KidCash) => ({ id: account.memberId, name: account.memberName, sortOrder: member?.sortOrder ?? 0 });
  kids.sort((a, b) => order(person(a), person(b)));
  return { kids, requests, loading: accounts.loading, error: accounts.error, refetch: accounts.refetch };
}

export function refreshCash() {
  invalidateQueriesWithPrefix('/api/sanders-cash');
  invalidateQueriesWithPrefix('/api/rewards');
  invalidateQueriesWithPrefix('/api/dashboard');
}

/** Kids act for themselves; adults who can award act for anyone. */
export function useCanActFor() {
  const { user, hasPermission } = useAuth();
  return (memberId: string) => hasPermission('sanders_cash.award') || (user?.role === 'kid' && user.memberId === memberId);
}
