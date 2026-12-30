import { useState } from 'react';
import { api, type Redemption } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { formatMoney } from '../../lib/money';
import { toast, toastError } from '../../lib/toast';
import { Avatar } from '../ui/Avatar';
import { refreshCash } from './useCash';

export function RewardRequests({ requests }: { requests: Redemption[] }) {
  const { user, hasPermission } = useAuth();
  const [busy, setBusy] = useState('');
  const canResolve = hasPermission('rewards.resolve');
  if (!requests.length) return null;

  const resolve = async (request: Redemption, status: 'approved' | 'denied') => {
    setBusy(request.id);
    try {
      await api.put(`/api/rewards/redemptions/${request.id}`, { status });
      toast(status === 'approved' ? `${request.memberName} gets ${request.rewardName}` : `Told ${request.memberName} not this time`, status === 'approved' ? 'success' : 'info');
    } catch (err) {
      toastError(err, 'Could not save that. Try again.');
    } finally {
      setBusy('');
      refreshCash();
    }
  };

  const withdraw = async (request: Redemption) => {
    setBusy(request.id);
    try {
      await api.delete(`/api/rewards/redemptions/${request.id}`);
      toast(`${request.rewardName} is not asked for any more`, 'info');
    } catch (err) {
      toastError(err, 'Could not take that back. Try again.');
    } finally {
      setBusy('');
      refreshCash();
    }
  };

  return (
    <section className="hz-card hz-card--attention" aria-label="Reward requests">
      <h2 className="mb-2 font-semibold">{canResolve ? 'Waiting for you' : 'Waiting for a parent'}</h2>
      <ul className="space-y-2">
        {requests.map((request) => (
          <li key={request.id} className="flex flex-wrap items-center gap-3">
            <Avatar name={request.memberName} color={request.memberColor} size={40} />
            <p className="min-w-40 flex-1"><b>{request.memberName}</b> asked for <b>{request.rewardName}</b><span className="block text-sm text-ink-muted">{formatMoney(request.rewardCost)}</span></p>
            {!canResolve && (request.memberId === user?.memberId || request.requestedBy === user?.memberId) && (
              <button type="button" className="hz-button" disabled={busy === request.id} aria-label={`Take back ${request.rewardName}`} onClick={() => withdraw(request)}>Take back</button>
            )}
            {canResolve && (
              <div className="flex gap-2">
                <button type="button" className="hz-button" disabled={busy === request.id} onClick={() => resolve(request, 'denied')}>Not now</button>
                <button type="button" className="hz-button hz-button--primary" disabled={busy === request.id} onClick={() => resolve(request, 'approved')}>Approve</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
