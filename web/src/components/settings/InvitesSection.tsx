import { useState } from 'react';
import { api } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { ROLES } from '../../lib/family';
import { invalidateQueriesWithPrefix, useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { CopyLink } from '../ui/CopyLink';
import { FormDialog } from '../ui/FormDialog';
import { Section } from '../ui/SettingRow';
import { Select } from '../ui/Select';
import { LoadError, LoadingRows } from '../ui/States';

interface Invite {
  id: string;
  /** Left out for an admin: that link is shown once, when it is made. */
  token?: string;
  role: string;
  expiresAt: string;
  createdByName: string;
}

export function InvitesSection() {
  const { hasPermission } = useAuth();
  const timezone = useTimezone();
  const allowed = hasPermission('invites.manage');
  const { data: invites, error, refetch } = useQuery<Invite[]>(allowed ? '/api/invites' : null, () => api.get('/api/invites'));
  const [making, setMaking] = useState(false);
  const [canceling, setCanceling] = useState<Invite | null>(null);
  if (!allowed) return null;
  const about = (invite: Invite) => `${ROLES[invite.role] ?? invite.role}, from ${invite.createdByName}, until ${formatDate(new Date(invite.expiresAt), timezone, { month: 'long', day: 'numeric' })}`;
  const refresh = () => invalidateQueriesWithPrefix('/api/invites');

  return (
    <Section title="Invites" intro="Send a link to one person. It works once, for seven days." action={<button type="button" className="hz-button" onClick={() => setMaking(true)}>Invite someone</button>}>
      {error && <LoadError what="invites" onRetry={refetch} shown={Boolean(invites)} />}
      {!invites && !error && <LoadingRows label="Loading invites" />}
      {invites?.length === 0 && <p className="py-3 text-ink-muted">No open invites.</p>}
      <ul className="hz-rows">
        {invites?.map((invite) => (
          <li key={invite.id} className="flex flex-wrap items-end gap-3 py-3">
            <div className="min-w-0 flex-1 basis-64">
              {invite.token
                ? <CopyLink label={about(invite)} link={`${window.location.origin}/join/${invite.token}`} />
                : <><p>{about(invite)}</p><p className="text-ink-muted">Link shown once. Make a new one if it is lost.</p></>}
            </div>
            <button type="button" className="hz-button hz-button--ghost text-negative" onClick={() => setCanceling(invite)}>Cancel invite</button>
          </li>
        ))}
      </ul>
      {making && <InviteDialog onClose={() => { setMaking(false); refresh(); }} />}
      {canceling && (
        <ConfirmDialog
          title={`Cancel this ${(ROLES[canceling.role] ?? '').toLowerCase()} invite?`}
          message="Its link stops working right away."
          action="Cancel invite"
          keep="Keep invite"
          danger
          onConfirm={async () => { await api.delete(`/api/invites/${canceling.id}`); refresh(); }}
          onClose={() => setCanceling(null)}
        />
      )}
    </Section>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const [role, setRole] = useState('parent');
  return (
    <FormDialog size="small" title="Invite someone" description="They choose their own name and password." action="Make a link" save={() => api.post('/api/invites', { role })} onClose={onClose}>
      <div className="hz-field"><span>Role</span>
        <Select aria-label="Role" value={role} onValueChange={setRole} className="hz-input">
          <option value="parent">Parent</option>
          <option value="kid">Kid</option>
        </Select>
      </div>
    </FormDialog>
  );
}
