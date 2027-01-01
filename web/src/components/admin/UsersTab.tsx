import { useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { ROLES } from '../../lib/family';
import { useQuery } from '../../lib/query';
import { formatDate, useTimezone } from '../../lib/timezone';
import { AddMemberDialog, MemberDialog } from '../settings/MemberDialog';
import { Avatar } from '../ui/Avatar';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';

interface AdminUser extends FamilyMember { hasPassword: boolean; provider: string; lastSignInAt?: string | null }

export function UsersTab() {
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
          const member = members?.find(({ id }) => id === user.id);
          return (
            <div key={user.id} className="flex items-center gap-3">
              <Avatar name={user.name} color={user.color} photo={user.avatarUrl} size={44} />
              <div className="min-w-0 flex-1">
                <SettingRow title={user.name} badge={user.disabled && <Badge status="off">Disabled</Badge>} about={[ROLES[user.role], user.username, user.email, signIn(user)].filter(Boolean).join(' · ')}>
                  {member && <button type="button" className="hz-button" aria-label={`Edit ${user.name}`} onClick={() => setOpen({ ...member, email: user.email, disabled: user.disabled, canLogin: user.hasPassword, singleSignOn: Boolean(user.provider) })}>Edit</button>}
                </SettingRow>
              </div>
            </div>
          );
        })}
      </div>
      {open === 'add' && <AddMemberDialog onClose={() => setOpen(null)} />}
      {open && open !== 'add' && <MemberDialog member={open} onClose={() => setOpen(null)} />}
    </Section>
  );
}
