import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type Connection, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { refreshFamily, REMOVAL, shortestPassword, showMember, type AdminUser } from '../../lib/family';
import { ageOn } from '../../lib/people';
import { useQuery } from '../../lib/query';
import { toast } from '../../lib/toast';
import { useToday } from '../../hooks/useNow';
import { Avatar } from '../ui/Avatar';
import { ColorChoice, FIRST_COLOR } from '../ui/ColorChoice';
import { FormDialog } from '../ui/FormDialog';
import { Dialog } from '../ui/Dialog';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { AvatarPhotoPicker } from './AvatarPhotoPicker';
import { ConnectionsTable } from './ConnectionsTable';
import { MemberPermissions } from './MemberPermissions';
import { useOwnPassword } from './ownPassword';

export function PhotoField({ name, color, photo, onChange, onAdjusting }: { name: string; color: string; photo: string; onChange: (url: string) => void; /** A photo is being cropped, so the form cannot be saved yet. */ onAdjusting: (now: boolean) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <AvatarPhotoPicker onAdjusting={onAdjusting} onCropped={async (file) => onChange((await api.upload('/api/uploads', file)).url)}>
        <Avatar name={name || '?'} color={color} photo={photo} size={80} />
      </AvatarPhotoPicker>
      {photo && <button type="button" data-changes className="hz-button hz-button--ghost text-negative" onClick={() => onChange('')}>Remove photo</button>}
    </div>
  );
}

/** How someone signs in, as another person sets it for them. */
function SignInFields({ role, known, singleSignOn = false, username, password, onChange }: {
  role: string; known: boolean; singleSignOn?: boolean; username: string; password: string; onChange: (change: { username?: string; password?: string }) => void;
}) {
  const shortest = shortestPassword(role);
  const required = !singleSignOn && (role !== 'kid' || Boolean(username || password));
  return (
    <fieldset className="space-y-4">
      <legend className="font-semibold">Sign-in</legend>
      <p className="text-ink-muted">{known ? 'A new password signs their devices out.' : singleSignOn ? 'They sign in with single sign-on. A password is optional and works beside it.' : role === 'kid' ? 'Optional. With a username and password they can use their own device.' : 'They sign in with this on their own phone or computer.'}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="hz-field">Username<input className="hz-input" autoCapitalize="none" autoComplete="off" required={known || required} value={username} onChange={(event) => onChange({ username: event.target.value })} /></label>
        <label className="hz-field">{known ? 'New password' : 'Password'}<input type="password" className="hz-input" autoComplete="new-password" minLength={shortest} required={!known && required} value={password} onChange={(event) => onChange({ password: event.target.value })} /><span>{known ? 'Leave blank to keep it. ' : ''}At least {shortest} characters.</span></label>
      </div>
    </fieldset>
  );
}

export function MemberDialog({ member, onClose }: { member: FamilyMember; onClose: () => void }) {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const self = member.id === user?.memberId;
  const { data: users } = useQuery<AdminUser[]>(isAdmin && !self ? '/api/admin/users' : null, () => api.get('/api/admin/users'));
  const connections = users?.find(({ id }) => id === member.id)?.connections;
  const [adjusting, setAdjusting] = useState(false);
  const [disconnecting, setDisconnecting] = useState<Connection | null>(null);
  const signsIn = member.canLogin || Boolean(member.singleSignOn);
  const isAdult = member.role !== 'kid';
  const [form, setForm] = useState({
    name: member.name, color: member.color, birthday: member.birthday || '', avatarUrl: member.avatarUrl || '',
    email: member.email ?? '', username: member.username ?? '', password: '', role: member.role, disabled: member.disabled ?? false,
  });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const today = useToday();
  const newPassword = !self && (signsIn || Boolean(form.username.trim())) && Boolean(form.password);
  const newAdmin = isAdmin && !self && form.role === 'admin' && member.role !== 'admin';
  const own = useOwnPassword(newPassword || newAdmin, newPassword ? 'Needed to set someone’s password' : 'Needed to make someone an admin');

  const save = async () => {
    const { username, password, role, disabled, email, ...profile } = form;
    const change = {
      ...profile,
      name: form.name.trim(),
      // Only what changed: this page may not have been told what was there.
      ...(!self && email.trim() !== (member.email ?? '') ? { email: email.trim() } : {}),
      ...(!self && (signsIn || username.trim()) ? { username: username.trim() } : {}),
      ...(isAdmin && !self && role !== member.role ? { role } : {}),
      ...(isAdmin && !self && disabled !== (member.disabled ?? false) ? { disabled } : {}),
    };
    await api.put(`/api/family/${member.id}`, { ...change, ...(newPassword ? { password } : {}), ...own.sent });
    showMember(member.id, { ...change, ...(newPassword ? { hasPassword: true } : {}) });
    refreshFamily();
  };

  const disconnect = async ({ provider, providerName }: Connection) => {
    await api.post(`/api/admin/users/${member.id}/disconnect`, { provider });
    showMember(member.id, { connections: connections?.filter((connection) => connection.provider !== provider) });
    toast(`${providerName} is disconnected for ${member.name}`, 'success');
    refreshFamily();
  };

  return (
    <>
      <FormDialog
        title={`Edit ${member.name}`}
        save={save}
        canSave={Boolean(form.name.trim()) && own.canSave && !adjusting}
        remove={self ? undefined : {
          action: 'Remove', title: `Remove ${member.name}?`, message: `${REMOVAL[isAdult ? 'adult' : 'kid'](member.name)}${isAdmin && signsIn ? ' To stop them signing in and keep all of it, turn off “Can sign in” instead.' : ''}`,
          run: async () => { await api.delete(`/api/family/${member.id}`); refreshFamily(); },
        }}
        onClose={onClose}
      >
        <PhotoField name={form.name} color={form.color} photo={form.avatarUrl} onChange={(avatarUrl) => set({ avatarUrl })} onAdjusting={setAdjusting} />
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="hz-field">Name<input className="hz-input" required value={form.name} onChange={(event) => set({ name: event.target.value })} /></label>
          <label className="hz-field">Birthday<input type="date" className="hz-input" value={form.birthday} onChange={(event) => set({ birthday: event.target.value })} />{form.birthday && <span>{ageOn(form.birthday, today)} years old</span>}</label>
        </div>
        <ColorChoice value={form.color} onChange={(color) => set({ color })} />
        {self
          ? <p className="text-ink-muted">Your username, email and password are in <Link className="text-brand-soft underline" to="/settings/account">Account</Link>.</p>
          : <>
            {isAdult && <label className="hz-field">Email<input type="email" className="hz-input" autoComplete="off" value={form.email} onChange={(event) => set({ email: event.target.value })} /></label>}
            <SignInFields role={member.role} known={member.canLogin} singleSignOn={member.singleSignOn} username={form.username} password={form.password} onChange={set} />
          </>}
        {Boolean(connections?.length) && (
          <section>
            <h3 className="font-semibold">Single sign-on</h3>
            <p className="pb-2 text-ink-muted">{member.canLogin ? 'They can also sign in with their password' : 'Set a password first, or they can’t get in'}</p>
            <ConnectionsTable connections={connections!} disabled={!member.canLogin} onDisconnect={setDisconnecting} />
          </section>
        )}
        {isAdmin && !self && (
          <fieldset>
            <legend className="font-semibold">Access</legend>
            {isAdult && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={form.role === 'admin'} onChange={(event) => set({ role: event.target.checked ? 'admin' : 'parent' })} />Admin: can do everything, and manage other admins</label>}
            {signsIn && <label className="flex min-h-11 items-center gap-3"><input type="checkbox" className="size-5 accent-brand" checked={!form.disabled} onChange={(event) => set({ disabled: !event.target.checked })} />Can sign in</label>}
          </fieldset>
        )}
        {own.field}
      </FormDialog>
      {disconnecting && (
        <ConfirmDialog
          danger title={`Disconnect ${disconnecting.providerName} for ${member.name}?`} action="Disconnect"
          message="They are signed out and sign in with their password. They can connect again with that password. To keep someone out, disable the account instead."
          onConfirm={() => disconnect(disconnecting)}
          onClose={() => setDisconnecting(null)}
        />
      )}
    </>
  );
}

export function AddMemberDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ name: '', role: 'kid' as 'kid' | 'parent', color: FIRST_COLOR, username: '', password: '' });
  const set = (change: Partial<typeof form>) => setForm({ ...form, ...change });
  const save = async () => {
    const { username, password, ...profile } = form;
    await api.post('/api/family', { ...profile, name: form.name.trim(), ...(username.trim() ? { username: username.trim(), password } : {}) });
    refreshFamily();
  };
  return (
    <FormDialog title="Add someone" action={form.role === 'kid' ? 'Add kid' : 'Add parent'} save={save} canSave={Boolean(form.name.trim())} onClose={onClose}>
      <label className="hz-field">Name<input className="hz-input" required value={form.name} onChange={(event) => set({ name: event.target.value })} /></label>
      <div role="group" aria-label="Role" className="hz-field"><span>Role</span>
        <div className="flex gap-2">
          {([['kid', 'Kid'], ['parent', 'Parent']] as const).map(([role, label]) => <button key={role} type="button" className="hz-button flex-1" aria-pressed={form.role === role} onClick={() => set({ role })}>{label}</button>)}
        </div>
      </div>
      <ColorChoice value={form.color} onChange={(color) => set({ color })} />
      <SignInFields role={form.role} known={false} username={form.username} password={form.password} onChange={set} />
    </FormDialog>
  );
}

export function PermissionsDialog({ member, onClose }: { member: FamilyMember; onClose: () => void }) {
  return (
    <Dialog title={`What ${member.name} can do`} description={`Changes save right away and show after ${member.name} reloads.`} onClose={onClose}>
      <MemberPermissions member={member} />
      <div className="hz-dialog-actions"><button type="button" className="hz-button hz-button--primary" onClick={onClose}>Done</button></div>
    </Dialog>
  );
}
