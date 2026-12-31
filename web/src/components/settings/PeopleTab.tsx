import { useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { ROLES } from '../../lib/family';
import { ageOn } from '../../lib/people';
import { useQuery } from '../../lib/query';
import { useToday } from '../../hooks/useNow';
import { Avatar } from '../ui/Avatar';
import { Badge, Section, SettingRow } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { InvitesSection } from './InvitesSection';
import { AddMemberDialog, MemberDialog, PermissionsDialog } from './MemberDialog';

export function PeopleTab() {
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission('family.manage');
  const isAdmin = user?.role === 'admin';
  const { data: members, error, refetch } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [open, setOpen] = useState<{ what: 'edit' | 'permissions'; member: FamilyMember } | 'add' | null>(null);
  const today = useToday();
  const close = () => setOpen(null);

  return (
    <>
      <Section title="People" intro="Everyone in this family." action={canManage && <button type="button" className="hz-button" onClick={() => setOpen('add')}>Add someone</button>}>
        {error && <LoadError what="the family" onRetry={refetch} shown={Boolean(members)} />}
        {!members && !error && <LoadingRows label="Loading the family" />}
        {members?.length === 0 && <p className="py-3 text-ink-muted">Nobody yet.</p>}
        <div className="hz-rows">
          {members?.map((member) => (
            <SettingRow
              key={member.id}
              media={<Avatar name={member.name} color={member.color} photo={member.avatarUrl} size={44} />}
              title={member.name}
              badge={member.disabled && <Badge status="off">Disabled</Badge>}
              about={[ROLES[member.role], member.birthday && `${ageOn(member.birthday, today)} years old`, (member.canLogin || member.singleSignOn) && 'signs in'].filter(Boolean).join(' · ')}
            >
              {isAdmin && member.role !== 'admin' && <button type="button" className="hz-button" aria-label={`Permissions of ${member.name}`} onClick={() => setOpen({ what: 'permissions', member })}>Permissions</button>}
              {canManage && (member.role !== 'admin' || isAdmin) && <button type="button" className="hz-button" aria-label={`Edit ${member.name}`} onClick={() => setOpen({ what: 'edit', member })}>Edit</button>}
            </SettingRow>
          ))}
        </div>
      </Section>
      <InvitesSection />
      {open === 'add' && <AddMemberDialog onClose={close} />}
      {open && open !== 'add' && (open.what === 'edit' ? <MemberDialog member={open.member} onClose={close} /> : <PermissionsDialog member={open.member} onClose={close} />)}
    </>
  );
}
