import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { toastError } from '../../lib/toast';
import { CopyLink } from '../ui/CopyLink';
import { Select } from '../ui/Select';
import { LoadError } from '../ui/States';

interface Invite {
  id: string;
  token: string;
  role: string;
  expiresAt: string;
  createdByName: string;
}

export function InvitesTab() {
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const allowed = hasPermission('invites.manage');
  const { data: invites = [], error, refetch } = useQuery<Invite[]>(allowed ? '/api/invites' : null, () => api.get('/api/invites'));
  const [role, setRole] = useState('parent');
  const [busy, setBusy] = useState(false);
  if (!allowed) return null;

  const run = async (work: () => Promise<unknown>, problem: string) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      toastError(err, problem);
    } finally {
      setBusy(false);
      invalidateQueriesWithPrefix('/api/invites');
    }
  };

  return (
    <section className="hz-card space-y-5">
      <form className="flex flex-wrap items-end gap-3" onSubmit={(event) => { event.preventDefault(); void run(() => api.post('/api/invites', { role }), 'Could not make an invite.'); }}>
        <div className="hz-field min-w-40 flex-1">
          <span>Invite a</span>
          <Select aria-label="Invite a" value={role} onValueChange={setRole} className="hz-input">
            <option value="parent">Parent</option>
            <option value="kid">Kid</option>
          </Select>
        </div>
        <button type="submit" className="hz-button hz-button--primary" disabled={busy}>Make a link</button>
      </form>

      <div>
        <h3 className="font-semibold">Open invites</h3>
        <p className="text-sm text-ink-muted">Send a link to one person. It works once, for seven days.</p>
        {error && <LoadError what="invites" onRetry={refetch} />}
        {!error && invites.length === 0 && <p className="mt-3 text-sm text-ink-muted">No open invites.</p>}
        <ul className="mt-3 space-y-3">
          {invites.map((invite) => (
            <li key={invite.id} className="flex flex-wrap items-end gap-3 rounded-xl bg-panel-hover p-3">
              <div className="min-w-0 flex-1 basis-64">
                <CopyLink label={`${invite.role === 'kid' ? 'Kid' : invite.role === 'admin' ? 'Admin' : 'Parent'}, from ${invite.createdByName}, until ${formatDate(new Date(invite.expiresAt), timezone, { month: 'long', day: 'numeric' })}`} link={`${window.location.origin}/join/${invite.token}`} />
              </div>
              <button type="button" className="hz-button hz-button--danger" disabled={busy} onClick={() => void run(() => api.delete(`/api/invites/${invite.id}`), 'Could not cancel this invite.')}>Cancel invite</button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
