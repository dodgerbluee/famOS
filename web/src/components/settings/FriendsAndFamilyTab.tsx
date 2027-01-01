import { FormDialog } from '../ui/FormDialog';
import { Section } from '../ui/SettingRow';
import { LoadError, LoadingRows } from '../ui/States';
import { usePressHold } from '../../hooks/usePressHold';
import { Select } from '../ui/Select';
import { useEffect, useState } from 'react';
import { api, type CountdownPerson, type FamilyMember } from '../../api/client';
import { useAuth } from '../../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../../lib/query';
import { AvatarPhotoPicker } from './AvatarPhotoPicker';

const directoryPath = '/api/friends-and-family';

export function FriendsAndFamilyTab() {
  const { user } = useAuth();
  const directoryKey = user ? `${directoryPath}:${user.familyId}` : null;
  const { data: people = [], error, loading, refetch } = useQuery<CountdownPerson[]>(directoryKey, () => api.get(directoryPath));
  const { data: members = [] } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'));
  const [editing, setEditing] = useState<CountdownPerson | 'new' | null>(null);
  const person = editing === 'new' ? undefined : editing ?? undefined;

  function refreshDirectory() {
    if (directoryKey) invalidateQuery(directoryKey);
    invalidateQuery('/api/countdowns');
  }

  return (
    <Section title="Friends and family" intro="Their photo shows on a countdown or an event on Home that has their name or nickname in its title." action={<button type="button" className="hz-button" onClick={() => setEditing('new')}>Add person</button>}>
      {error && <LoadError what="friends and family" onRetry={refetch} shown={people.length > 0} />}
      {loading && people.length === 0 && <LoadingRows label="Loading people" />}
      {!loading && !error && people.length === 0 && <p className="py-3 text-ink-muted">Nobody yet. Add a person to see their photo on countdowns.</p>}
      {people.length > 0 && (
        <ul className="horizon-card-grid">
          {people.map(entry => <DirectoryCard key={entry.id} entry={entry} onEdit={() => setEditing(entry)} />)}
        </ul>
      )}
      {editing && (
        <PersonDialog
          person={person}
          members={members.filter((member) => member.id === person?.memberId || !people.some((entry) => entry.memberId === member.id))}
          onChanged={refreshDirectory}
          onClose={() => setEditing(null)}
        />
      )}
    </Section>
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

function PersonDialog({ person, members, onChanged, onClose }: {
  person?: CountdownPerson;
  members: FamilyMember[];
  onChanged: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(person?.name ?? '');
  const [nicknames, setNicknames] = useState(person?.nicknames.join(', ') ?? '');
  const [memberId, setMemberId] = useState(person?.memberId ?? '');
  const [photoUrl, setPhotoUrl] = useState(person?.photoUrl ?? '');
  const [photo, setPhoto] = useState<{ file: File; preview: string }>();
  const memberAvatar = members.find((member) => member.id === memberId)?.avatarUrl;
  const preview = photo?.preview || photoUrl || memberAvatar || (memberId === person?.memberId ? person?.memberAvatarUrl : '') || '';
  const path = person ? `${directoryPath}/${person.id}` : directoryPath;

  useEffect(() => {
    return () => { if (photo) URL.revokeObjectURL(photo.preview); };
  }, [photo]);

  const [adjusting, setAdjusting] = useState(false);
  async function save() {
    let url = photoUrl;
    if (photo) {
      url = (await api.upload('/api/uploads', photo.file)).url;
      setPhotoUrl(url);
      setPhoto(undefined);
    }
    const body = { name, nicknames: nicknames.split(',').map((nickname) => nickname.trim()).filter(Boolean), memberId, photoUrl: url };
    if (person) await api.put(path, body);
    else await api.post(path, body);
    onChanged();
  }

  return (
    <FormDialog
      title={person ? `Edit ${person.name}` : 'Add a person'}
      action={person ? 'Save' : 'Add person'}
      save={save}
      canSave={Boolean(name.trim()) && !adjusting}
      remove={person && { action: 'Remove', title: `Remove ${person.name}?`, message: 'Their photo no longer shows on countdowns and events. The countdowns stay.', run: async () => { await api.delete(path); onChanged(); } }}
      onClose={onClose}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="hz-field">Name<input required className="hz-input" value={name} onChange={(event) => setName(event.target.value)} /></label>
        <label className="hz-field">Nicknames<input className="hz-input" value={nicknames} onChange={(event) => setNicknames(event.target.value)} placeholder="Rosie, Rose" /><span>Separate them with commas.</span></label>
      </div>
      <div className="hz-field"><span>Someone in this family</span>
        <Select aria-label="Someone in this family" value={memberId} onValueChange={(id) => {
          const member = members.find((entry) => entry.id === id);
          setMemberId(id);
          if (member && !name.trim()) setName(member.name);
        }} className="hz-input">
          <option value="">No</option>
          {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
        </Select>
        {memberId && <span>Uses their profile photo unless you choose another here.</span>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <AvatarPhotoPicker onAdjusting={setAdjusting} onCropped={(file) => setPhoto({ file, preview: URL.createObjectURL(file) })}>
          <PersonPhoto url={preview} name={name} />
        </AvatarPhotoPicker>
        <span>Photo</span>
        {(photo || photoUrl) && <button type="button" data-changes onClick={() => { setPhoto(undefined); setPhotoUrl(''); }} className="hz-button hz-button--ghost text-negative">Remove photo</button>}
      </div>
    </FormDialog>
  );
}
