import { Avatar } from '../ui/Avatar';
import { useEffect, useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { toastError } from '../../lib/toast';
import { invalidateQueriesWithPrefix, invalidateQuery } from '../../lib/query';
import { ageOn } from '../../lib/people';
import { getDateKey, useTimezone } from '../../lib/timezone';
import { useAuth } from '../../contexts/AuthContext';
import { MemberPermissions } from './MemberPermissions';
import { AvatarPhotoPicker } from './AvatarPhotoPicker';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Dialog } from '../ui/Dialog';

const COLORS = ['#f38ba8', '#89b4fa', '#a6e3a1', '#f9e2af', '#f5c2e7', '#fab387', '#94e2d5', '#cba6f7'];

interface EditPopupProps {
  member: FamilyMember;
  onClose: () => void;
  onSaved: () => void;
}

function MemberEditPopup({ member, onClose, onSaved }: EditPopupProps) {
  const [name, setName] = useState(member.name);
  const [color, setColor] = useState(member.color);
  const [birthday, setBirthday] = useState(member.birthday || '');
  const [avatarPreview, setAvatarPreview] = useState(member.avatarUrl || '');
  const [username, setUsername] = useState(member.username || '');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState(member.role);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const today = getDateKey(new Date(), useTimezone());
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const canChange = isAdmin || member.role !== 'admin';
  const isAdult = member.role === 'admin' || member.role === 'parent';

  const handleCroppedUpload = async (file: File) => {
    const result = await api.upload('/api/uploads', file);
    setAvatarPreview(result.url);
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        name,
        color,
        birthday,
        avatarUrl: avatarPreview,
        role,
      };
      const wantsLogin = isAdult || member.canLogin || Boolean(username.trim() || password);
      if (wantsLogin) {
        payload.username = username.trim();
        if (password) payload.password = password;
        if (!username.trim() || (!member.canLogin && !password)) {
          setError('Signing in needs both a username and a password.');
          setSaving(false);
          return;
        }
      }
      await api.put(`/api/family/${member.id}`, payload);
      invalidateQuery('/api/family');
      invalidateQuery('/api/countdowns');
      invalidateQueriesWithPrefix('/api/friends-and-family');
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Save failed');
      setSaving(false);
    }
  };

  return (
    <Dialog keepsTyping title={`Edit ${member.name}`} onClose={() => { if (!saving) onClose(); }}>
      <div className="space-y-4">
        <div className="flex flex-col items-center gap-2">
          <AvatarPhotoPicker onCropped={handleCroppedUpload}>
            {avatarPreview ? (
              <img src={avatarPreview} alt={member.name} className="w-20 h-20 rounded-full object-cover" />
            ) : (
              <div className="w-20 h-20 rounded-full flex items-center justify-center text-3xl font-bold text-canvas" style={{ backgroundColor: color }}>
                {name[0] || '?'}
              </div>
            )}
          </AvatarPhotoPicker>
          {avatarPreview && (
            <button type="button" onClick={() => setAvatarPreview('')} className="text-negative text-xs">Remove photo</button>
          )}
        </div>

        <div>
          <label htmlFor="member-name" className="block text-sm text-ink-muted mb-1">Name</label>
          <input id="member-name" type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand" />
        </div>

        <div>
          <label htmlFor="member-birthday" className="block text-sm text-ink-muted mb-1">Birthday</label>
          <input id="member-birthday" type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} className="w-full bg-panel-raised text-ink rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-brand" />
          {birthday && <p className="text-ink-muted text-xs mt-1">Age: {ageOn(birthday, today)}</p>}
        </div>

        <div>
          <p className="block text-sm text-ink-muted mb-1">Color</p>
          <div className="flex gap-2 flex-wrap">
            {COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Color ${COLORS.indexOf(c) + 1}`} aria-pressed={color === c} onClick={() => setColor(c)} className={`w-10 h-10 rounded-full transition-transform ${color === c ? 'scale-125 ring-2 ring-white' : ''}`} style={{ backgroundColor: c }} />
            ))}
          </div>
        </div>

        {canChange && (
          <div className="space-y-3 bg-panel-raised rounded-xl p-4">
            <div>
              <p className="text-ink text-sm font-medium">Sign-in</p>
              <p className="text-ink-muted text-xs mt-0.5">
                {member.canLogin ? 'Can sign in on their own device. A new password signs their other devices out.' : 'Optional for kids: set a username and password so they can sign in on their own device.'}
              </p>
            </div>
            <div>
              <label htmlFor="member-username" className="block text-sm text-ink-muted mb-1">Username</label>
              <input id="member-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className="hz-input" />
            </div>
            <div>
              <label htmlFor="member-password" className="block text-sm text-ink-muted mb-1">{member.canLogin ? 'New password (optional)' : 'Password'}</label>
              <input id="member-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} minLength={member.role === 'kid' ? 4 : 8} autoComplete="new-password" aria-describedby="member-password-help" className="hz-input" />
              <p id="member-password-help" className="text-ink-muted text-xs mt-1">At least {member.role === 'kid' ? 4 : 8} characters.</p>
            </div>
          </div>
        )}

        {isAdmin && isAdult && member.id !== user?.memberId && (
          <label className="flex min-h-11 items-center gap-3 text-sm text-ink">
            <input type="checkbox" className="size-5" checked={role === 'admin'} onChange={(event) => setRole(event.target.checked ? 'admin' : 'parent')} />
            Admin: can do everything, and manage other admins
          </label>
        )}

        {isAdmin && member.role !== 'admin' && <MemberPermissions member={member} />}

        {error && <p role="alert" className="text-negative text-sm">{error}</p>}

        <button onClick={handleSave} disabled={saving || !name.trim()} className="w-full bg-positive text-canvas font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50">
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      </div>
    </Dialog>
  );
}

export function FamilyTab() {
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission('family.manage');
  const mayChange = (member: FamilyMember) => canManage && (member.role !== 'admin' || user?.role === 'admin');
  const [removing, setRemoving] = useState<FamilyMember | null>(null);
  const today = getDateKey(new Date(), useTimezone());
  const [members, setMembers] = useState<FamilyMember[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [editingMember, setEditingMember] = useState<FamilyMember | null>(null);
  const [name, setName] = useState('');
  const [role, setRole] = useState<'parent' | 'kid'>('kid');
  const [color, setColor] = useState(COLORS[0]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState('');
  const [adding, setAdding] = useState(false);

  const load = () => {
    api.get<FamilyMember[]>('/api/family').then(setMembers).catch((error) => toastError(error, 'Could not load the family.'));
  };

  useEffect(load, []);

  const closeAdd = () => {
    setShowForm(false);
    setName('');
    setRole('kid');
    setColor(COLORS[0]);
    setUsername('');
    setPassword('');
    setFormError('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (adding || !name.trim()) return;
    setAdding(true);
    setFormError('');
    try {
      await api.post('/api/family', {
        name: name.trim(),
        role,
        color,
        username: role === 'parent' ? username.trim() : undefined,
        password: role === 'parent' ? password : undefined,
      });
      closeAdd();
      invalidateQuery('/api/family');
      invalidateQuery('/api/countdowns');
      invalidateQuery('/api/dashboard');
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not add member');
    } finally {
      setAdding(false);
    }
  };

  const handleDelete = async (id: string) => {
    await api.delete(`/api/family/${id}`);
    invalidateQuery('/api/dashboard');
    invalidateQueriesWithPrefix('/api/sanders-cash');
    invalidateQuery('/api/family');
    invalidateQuery('/api/countdowns');
    invalidateQueriesWithPrefix('/api/friends-and-family');
    load();
  };

  return (
    <div className="bg-panel rounded-2xl p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-ink">Family Members</h2>
        {canManage && <button
          type="button"
          onClick={() => setShowForm(true)}
          className="min-h-11 rounded-control border border-brand/40 bg-brand/15 px-4 text-sm font-semibold text-brand-soft hover:bg-brand/25"
        >
          Add Member
        </button>}
      </div>

      {showForm && (
        <Dialog keepsTyping title="Add family member" onClose={() => { if (!adding) closeAdd(); }}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm text-ink-muted mb-1" htmlFor="new-family-name">Name</label>
              <input id="new-family-name" type="text" value={name} onChange={(e) => setName(e.target.value)} className="hz-input" required />
            </div>
            <div>
              <p className="block text-sm text-ink-muted mb-1">Role</p>
              <div className="flex gap-2">
                {(['kid', 'parent'] as const).map((r) => (
                  <button key={r} type="button" aria-pressed={role === r} onClick={() => setRole(r)} className={`flex-1 py-3 rounded-lg font-medium capitalize transition-colors min-h-[48px] ${role === r ? 'bg-brand-strong text-white' : 'bg-panel-hover text-ink-muted'}`}>
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <p className="block text-sm text-ink-muted mb-1">Color</p>
              <div className="flex gap-2 flex-wrap">
                {COLORS.map((c) => (
                  <button key={c} type="button" aria-label={`Color ${COLORS.indexOf(c) + 1}`} aria-pressed={color === c} onClick={() => setColor(c)} className={`w-10 h-10 rounded-full transition-transform ${color === c ? 'scale-125 ring-2 ring-white' : ''}`} style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
            {role === 'parent' && (
              <>
                <div>
                  <label className="block text-sm text-ink-muted mb-1" htmlFor="new-family-username">Username</label>
                  <input id="new-family-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" className="hz-input" />
                </div>
                <div>
                  <label className="block text-sm text-ink-muted mb-1" htmlFor="new-family-password">Password</label>
                  <input id="new-family-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" className="hz-input" />
                  <p className="text-ink-muted text-xs mt-1">At least 8 characters. They’ll sign in with this on their own phone or computer.</p>
                </div>
              </>
            )}
            {formError && <p role="alert" className="text-negative text-sm">{formError}</p>}
            <div className="flex justify-end gap-2 border-t border-border-subtle pt-3">
              <button type="button" onClick={closeAdd} disabled={adding} className="min-h-11 rounded-control border border-border px-4 text-sm font-semibold text-ink-muted">Cancel</button>
              <button type="submit" disabled={adding || !name.trim()} className="min-h-11 rounded-control bg-brand-strong px-4 text-sm font-semibold text-white disabled:opacity-50">
                {adding ? 'Adding…' : role === 'kid' ? 'Add Kid' : 'Add Parent'}
              </button>
            </div>
          </form>
        </Dialog>
      )}

      <div className="grid gap-2 md:grid-cols-2 min-[1500px]:grid-cols-3">
        {members.map((m) => (
          <div key={m.id} className="flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border-subtle bg-panel-raised p-3">
            <Avatar name={m.name} color={m.color} photo={m.avatarUrl} size={48} />
            <div className="min-w-28 flex-1">
              <p className="break-words font-medium text-ink">{m.name}</p>
              <p className="text-sm text-ink-muted">
                {{ admin: 'Admin', parent: 'Parent', kid: 'Kid' }[m.role as string] ?? m.role}
                {m.birthday && ` · ${ageOn(m.birthday, today)} years old`}
                {m.canLogin && ' · signs in'}
              </p>
            </div>
            {mayChange(m) && (
              <div className="flex gap-2">
                <button type="button" className="hz-button" aria-label={`Edit ${m.name}`} onClick={() => setEditingMember(m)}>Edit</button>
                {m.id !== user?.memberId && <button type="button" className="hz-button hz-button--danger" aria-label={`Remove ${m.name}`} onClick={() => setRemoving(m)}>Remove</button>}
              </div>
            )}
          </div>
        ))}
        {members.length === 0 && (
          <p className="text-ink-muted text-center py-4">No family members yet</p>
        )}
      </div>

      {removing && (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          message={removing.role === 'kid'
            ? `This permanently deletes ${removing.name}'s cash history, savings goals, private notes and task list. It cannot be undone.`
            : `${removing.name} can no longer sign in, and their task list and private notes are deleted. Cash they gave to kids stays. It cannot be undone.`}
          action={`Remove ${removing.name}`}
          danger
          onConfirm={() => handleDelete(removing.id)}
          onClose={() => setRemoving(null)}
        />
      )}

      {editingMember && (
        <MemberEditPopup member={editingMember} onClose={() => setEditingMember(null)} onSaved={load} />
      )}
    </div>
  );
}
