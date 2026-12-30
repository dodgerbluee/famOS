import { askConfirm } from '../../lib/confirm';
import { Dialog } from '../ui/Dialog';
import { usePressHold } from '../../hooks/usePressHold';
import { Select } from '../ui/Select';
import { useEffect, useState, type FormEvent } from 'react';
import { api, type CountdownPerson, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../../lib/query';
import { AvatarPhotoPicker } from './AvatarPhotoPicker';

const directoryPath = '/api/friends-and-family';
const fieldClass = 'mt-1 block w-full rounded-control border border-border bg-canvas px-3 py-2 text-ink';

export function FriendsAndFamilyTab() {
  const { user } = useAuth();
  const directoryKey = user ? `${directoryPath}:${user.familyId}` : null;
  const { data: people = [], error, loading } = useQuery<CountdownPerson[]>(directoryKey, () => api.get(directoryPath));
  const { data: members = [] } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [editing, setEditing] = useState<CountdownPerson | 'new' | null>(null);
  const person = editing === 'new' ? undefined : editing ?? undefined;

  function refreshDirectory() {
    if (directoryKey) invalidateQuery(directoryKey);
    invalidateQuery('/api/countdowns');
    setEditing(null);
  }

  return (
    <section className="space-y-4 rounded-card border border-border-subtle bg-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-ink">Friends and Family</h2>
        <button type="button" onClick={() => setEditing('new')} className="min-h-11 rounded-control border border-brand/40 bg-brand/15 px-4 text-sm font-semibold text-brand-soft hover:bg-brand/25">+ Add Person</button>
      </div>
      <p className="text-sm text-ink-muted">Photos appear on countdowns and Home announcements when an event title includes a person’s name or nickname.</p>
      {error && <p role="alert" className="text-negative">Could not load friends and family.</p>}
      {loading && <p className="text-ink-muted">Loading people…</p>}

      {editing && (
        <Dialog title={person ? 'Edit person' : 'New person'} onClose={() => setEditing(null)}>
          <PersonForm
            key={person?.id ?? 'new'}
            person={person}
            members={(members ?? []).filter((member) => member.id === person?.memberId || !people.some((entry) => entry.memberId === member.id))}
            onCancel={() => setEditing(null)}
            onSaved={refreshDirectory}
          />
        </Dialog>
      )}

      {!loading && !error && people.length === 0 && !editing && (
        <p className="rounded-control border border-dashed border-border p-4 text-sm text-ink-muted">Add a person to match their photo to countdowns.</p>
      )}
      {people.length > 0 && (
        <ul className="horizon-card-grid">
          {people.map(entry => <DirectoryCard key={entry.id} entry={entry} onEdit={() => setEditing(entry)} />)}
        </ul>
      )}
    </section>
  );
}

function DirectoryCard({ entry, onEdit }: { entry: CountdownPerson; onEdit: () => void }) {
  const hold = usePressHold(onEdit);
  return (
    <li className="min-w-0">
      <button
        type="button"
        {...hold}
        onClick={onEdit}
        onContextMenu={event => { event.preventDefault(); onEdit(); }}
        aria-label={`Edit ${entry.name}`}
        className="flex h-full w-full min-w-0 items-center gap-2 rounded-card border border-border-subtle bg-panel-raised p-3 text-left hover:bg-panel-hover"
      >
        <PersonPhoto url={entry.photoUrl || entry.memberAvatarUrl} name={entry.name} />
        <span className="min-w-0">
          <span className="block break-words font-semibold text-ink">{entry.name}</span>
          {entry.nicknames.length > 0 && <span className="block break-words text-xs text-ink-muted">{entry.nicknames.join(', ')}</span>}
        </span>
      </button>
    </li>
  );
}

function PersonPhoto({ url, name }: { url: string; name: string }) {
  return url
    ? <img src={url} alt="" className="size-12 shrink-0 rounded-full object-cover" />
    : <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-full bg-panel-hover font-bold text-brand-soft">{name.trim().slice(0, 1).toUpperCase() || '?'}</span>;
}

function PersonForm({ person, members, onCancel, onSaved }: {
  person?: CountdownPerson;
  members: FamilyMember[];
  onCancel: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(person?.name ?? '');
  const [nicknames, setNicknames] = useState(person?.nicknames.join(', ') ?? '');
  const [memberId, setMemberId] = useState(person?.memberId ?? '');
  const [photoUrl, setPhotoUrl] = useState(person?.photoUrl ?? '');
  const [photo, setPhoto] = useState<{ file: File; preview: string }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const memberAvatar = members.find((member) => member.id === memberId)?.avatarUrl;
  const preview = photo?.preview || photoUrl || memberAvatar || (memberId === person?.memberId ? person?.memberAvatarUrl : '') || '';
  const path = person ? `${directoryPath}/${person.id}` : directoryPath;

  useEffect(() => {
    return () => { if (photo) URL.revokeObjectURL(photo.preview); };
  }, [photo]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || pending) return;
    setPending(true);
    setError('');
    try {
      let url = photoUrl;
      if (photo) {
        url = (await api.upload('/api/uploads', photo.file)).url;
        setPhotoUrl(url);
        setPhoto(undefined);
      }
      const body = { name, nicknames: nicknames.split(',').map((nickname) => nickname.trim()).filter(Boolean), memberId, photoUrl: url };
      if (person) await api.put(path, body);
      else await api.post(path, body);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save person.');
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (!person || !(await askConfirm(`Remove ${person.name} from Friends and Family?`, 'Remove'))) return;
    setPending(true);
    setError('');
    try {
      await api.delete(path);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove person.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <fieldset disabled={pending} className="space-y-3">
        <label className="block text-sm font-medium text-ink">
          Link a household member
          <Select value={memberId} onValueChange={(value) => {
            const id = value;
            const member = members.find((entry) => entry.id === id);
            setMemberId(id);
            if (member && !name.trim()) setName(member.name);
          }} className={fieldClass}>
            <option value="">No household link</option>
            {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
          </Select>
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm font-medium text-ink">
            Name
            <input required value={name} onChange={(event) => setName(event.target.value)} className={fieldClass} />
          </label>
          <label className="text-sm font-medium text-ink">
            Nicknames
            <input value={nicknames} onChange={(event) => setNicknames(event.target.value)} placeholder="Rosie, Rose" className={fieldClass} />
            <span className="mt-1 block text-xs font-normal text-ink-muted">Separate names with commas.</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <AvatarPhotoPicker onCropped={(file) => setPhoto({ file, preview: URL.createObjectURL(file) })}>
            <PersonPhoto url={preview} name={name} />
          </AvatarPhotoPicker>
          <span className="text-sm font-medium text-ink">Photo</span>
          {(photo || photoUrl) && <button type="button" onClick={() => { setPhoto(undefined); setPhotoUrl(''); }} className="min-h-10 text-sm text-negative">Remove uploaded photo</button>}
        </div>
        {memberId && <p className="text-xs text-ink-muted">Uses their profile photo unless you upload a different one.</p>}
      </fieldset>
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={pending || !name.trim()} className="min-h-11 rounded-control bg-brand-strong px-4 font-semibold text-white disabled:opacity-50">Save person</button>
        <button type="button" disabled={pending} onClick={onCancel} className="min-h-11 px-3 text-sm text-ink-muted">Cancel</button>
        {person && <button type="button" disabled={pending} onClick={remove} className="ms-auto min-h-11 px-3 text-sm text-negative">Remove person</button>}
      </div>
    </form>
  );
}
