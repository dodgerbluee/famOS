import { useEffect, useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { invalidateQueriesWithPrefix, invalidateQuery } from '../../lib/query';
import { AvatarPhotoPicker } from './AvatarPhotoPicker';
import { Dialog } from '../ui/Dialog';

const COLORS = ['#f38ba8', '#89b4fa', '#a6e3a1', '#f9e2af', '#f5c2e7', '#fab387', '#94e2d5', '#cba6f7'];

function getAge(birthday: string): number | null {
  if (!birthday) return null;
  const birth = new Date(birthday + 'T00:00:00');
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return age;
}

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
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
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
      };
      if (isAdult) {
        payload.username = username.trim();
        if (password) payload.password = password;
        if (!member.canLogin && (!username.trim() || !password)) {
          setError('Username and password are required so this adult can sign in.');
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
    <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface rounded-2xl w-full max-w-md p-5 space-y-4 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-text-bright">Edit {member.name}</h3>
          <button onClick={onClose} className="text-text-dim text-2xl leading-none min-w-[44px] min-h-[44px] flex items-center justify-center">×</button>
        </div>

        <div className="flex flex-col items-center gap-2">
          <AvatarPhotoPicker onCropped={handleCroppedUpload}>
            {avatarPreview ? (
              <img src={avatarPreview} alt={member.name} className="w-20 h-20 rounded-full object-cover" />
            ) : (
              <div className="w-20 h-20 rounded-full flex items-center justify-center text-3xl font-bold text-bg" style={{ backgroundColor: color }}>
                {name[0] || '?'}
              </div>
            )}
          </AvatarPhotoPicker>
          {avatarPreview && (
            <button type="button" onClick={() => setAvatarPreview('')} className="text-accent-red text-xs">Remove photo</button>
          )}
        </div>

        <div>
          <label className="block text-sm text-text-dim mb-1">Name</label>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
        </div>

        <div>
          <label className="block text-sm text-text-dim mb-1">Birthday</label>
          <input type="date" value={birthday} onChange={(e) => setBirthday(e.target.value)} className="w-full bg-surface-light text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
          {birthday && <p className="text-text-dim text-xs mt-1">Age: {getAge(birthday)}</p>}
        </div>

        <div>
          <label className="block text-sm text-text-dim mb-1">Color</label>
          <div className="flex gap-2 flex-wrap">
            {COLORS.map((c) => (
              <button key={c} type="button" onClick={() => setColor(c)} className={`w-8 h-8 rounded-full transition-transform ${color === c ? 'scale-125 ring-2 ring-white' : ''}`} style={{ backgroundColor: c }} />
            ))}
          </div>
        </div>

        {isAdult && (
          <div className="space-y-3 bg-surface-light rounded-xl p-4">
            <div>
              <p className="text-text-bright text-sm font-medium">Sign-in</p>
              <p className="text-text-dim text-xs mt-0.5">
                {member.canLogin ? 'This adult can sign in on their own device.' : 'Set a username and password so they can sign in.'}
              </p>
            </div>
            <div>
              <label className="block text-sm text-text-dim mb-1">Username</label>
              <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
            </div>
            <div>
              <label className="block text-sm text-text-dim mb-1">{member.canLogin ? 'New password (optional)' : 'Password'}</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
            </div>
          </div>
        )}

        {error && <p className="text-accent-red text-sm">{error}</p>}

        <button onClick={handleSave} disabled={saving || !name.trim()} className="w-full bg-accent-green text-bg font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50">
          {saving ? 'Saving...' : 'Save Changes'}
        </button>
      </div>

    </div>
  );
}

export function FamilyTab() {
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
    api.get<FamilyMember[]>('/api/family').then(setMembers).catch(() => {});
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
    invalidateQuery('/api/family');
    invalidateQuery('/api/countdowns');
    invalidateQueriesWithPrefix('/api/friends-and-family');
    load();
  };

  return (
    <div className="bg-surface rounded-2xl p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-text-bright">Family Members</h2>
        <button
          type="button"
          onClick={() => setShowForm(true)}
          className="min-h-11 rounded-control border border-brand/40 bg-brand/15 px-4 text-sm font-semibold text-brand-soft hover:bg-brand/25"
        >
          Add Member
        </button>
      </div>

      {showForm && (
        <Dialog title="Add family member" onClose={() => { if (!adding) closeAdd(); }}>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-sm text-text-dim mb-1" htmlFor="new-family-name">Name</label>
              <input id="new-family-name" type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" required />
            </div>
            <div>
              <label className="block text-sm text-text-dim mb-1">Role</label>
              <div className="flex gap-2">
                {(['kid', 'parent'] as const).map((r) => (
                  <button key={r} type="button" aria-pressed={role === r} onClick={() => setRole(r)} className={`flex-1 py-3 rounded-lg font-medium capitalize transition-colors min-h-[48px] ${role === r ? 'bg-primary text-white' : 'bg-surface-lighter text-text-dim'}`}>
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-sm text-text-dim mb-1">Color</label>
              <div className="flex gap-2 flex-wrap">
                {COLORS.map((c) => (
                  <button key={c} type="button" onClick={() => setColor(c)} className={`w-10 h-10 rounded-full transition-transform ${color === c ? 'scale-125 ring-2 ring-white' : ''}`} style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
            {role === 'parent' && (
              <>
                <div>
                  <label className="block text-sm text-text-dim mb-1" htmlFor="new-family-username">Username</label>
                  <input id="new-family-username" type="text" value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
                </div>
                <div>
                  <label className="block text-sm text-text-dim mb-1" htmlFor="new-family-password">Password</label>
                  <input id="new-family-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete="new-password" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
                  <p className="text-text-dim text-xs mt-1">They’ll sign in with this on their own phone or computer.</p>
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

      <div className="horizon-card-grid">
        {members.map((m) => (
          <div key={m.id} className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-2 rounded-xl border border-border-subtle bg-surface-light p-3">
            {m.avatarUrl ? (
              <img src={m.avatarUrl} alt={m.name} className="w-12 h-12 rounded-full object-cover" />
            ) : (
              <div className="w-12 h-12 rounded-full flex items-center justify-center text-xl font-bold text-bg" style={{ backgroundColor: m.color }}>
                {m.name[0]}
              </div>
            )}
            <div className="flex-1">
              <p className="break-words text-text-bright font-medium">{m.name}</p>
              <p className="text-text-dim text-sm capitalize">
                {m.role === 'admin' ? 'adult (admin)' : m.role}
                {m.canLogin ? ' · can sign in' : ''}
                {m.birthday && ` · Age ${getAge(m.birthday)}`}
              </p>
            </div>
            <div className="col-span-2 flex flex-wrap gap-2">
            <button onClick={() => setEditingMember(m)} className="text-primary-light text-sm px-3 py-2 min-h-[48px]">Edit</button>
            <button onClick={() => handleDelete(m.id)} className="text-accent-red text-sm px-3 py-2 min-h-[48px]">Remove</button>
            </div>
          </div>
        ))}
        {members.length === 0 && (
          <p className="text-text-dim text-center py-4">No family members yet</p>
        )}
      </div>

      {editingMember && (
        <MemberEditPopup member={editingMember} onClose={() => setEditingMember(null)} onSaved={load} />
      )}
    </div>
  );
}
