import { useId, useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { ROLES, type AdminUser } from '../../lib/family';
import { useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { AddMemberDialog, MemberDialog } from '../settings/MemberDialog';
import { Avatar } from '../ui/Avatar';
import { Badge, Section } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';

export function UsersTab() {
  const id = useId();
  const timezone = useTimezone();
  const { data: users, error, refetch } = useQuery<AdminUser[]>('/api/admin/users', () => api.get('/api/admin/users'));
  const { data: members } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [open, setOpen] = useState<FamilyMember | 'add' | null>(null);
  const signIn = (user: AdminUser) => {
    if (!user.hasPassword && !user.provider) return 'does not sign in';
    return user.lastSignInAt ? `last signed in ${formatDate(new Date(user.lastSignInAt), timezone, { month: 'short', day: 'numeric', year: 'numeric' })}` : 'no sign-in recorded yet';
  };

  return (
    <Section title="Users" intro="Disable an account to stop someone signing in and keep what is theirs." action={<button type="button" className="hz-button" onClick={() => setOpen('add')}>Add user</button>}>
      {error && <LoadError what="the users" onRetry={refetch} shown={Boolean(users)} />}
      {!users && !error && <LoadingRows label="Loading users" />}
      <div className="hz-rows">
        {users?.map((user) => {
          const member = members?.find((one) => one.id === user.id);
          return (
            <button
              key={user.id} type="button" className="hz-row hz-row--press" disabled={!member}
              aria-label={`Edit ${user.name}`} aria-describedby={`${id}-${user.id}`}
              onClick={() => { if (member) setOpen({ ...member, ...user, canLogin: user.hasPassword, singleSignOn: Boolean(user.provider) }); }}
            >
              <Avatar name={user.name} color={user.color} photo={user.avatarUrl} size={44} />
              <span id={`${id}-${user.id}`} className="hz-row-copy">
                <b>{user.name}<Badge status="off">{user.role === 'admin' ? 'Instance admin' : ROLES[user.role]}</Badge>{user.disabled && <Badge status="error">Disabled</Badge>}</b>
                <span>{[user.username, user.email, signIn(user)].filter(Boolean).join(' · ')}</span>
              </span>
              <svg aria-hidden="true" className="size-4 shrink-0 text-ink-muted" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m7.5 5 5 5-5 5" /></svg>
            </button>
          );
        })}
      </div>
      {open === 'add' && <AddMemberDialog onClose={() => setOpen(null)} />}
      {open && open !== 'add' && <MemberDialog member={open} onClose={() => setOpen(null)} />}
    </Section>
  );
}
