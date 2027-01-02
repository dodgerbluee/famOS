import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError, type FamilyNote } from '../api/client';
import { DrawingPad } from '../components/notes/DrawingPad';
import { Segmented } from '../components/ui/Segmented';
import { useAuth } from '../contexts/AuthContext';
import { askConfirm } from '../lib/confirm';
import { getQueryData, invalidateQueriesWithPrefix, setQueryData, useQuery } from '../lib/query';
import { useUnsavedWork } from '../lib/unsaved';
import { toast, toastError } from '../lib/toast';

type Filter = 'all' | 'shared' | 'mine' | 'archived';

function emptyNote(userId: string, shared: boolean): FamilyNote {
  return { id: '', title: '', content: '', drawing: '', createdBy: userId, createdByName: '', pinned: false, archived: false, shared, createdAt: '', updatedAt: '' };
}

export function Notes() {
  const { user, hasPermission } = useAuth();
  const memberId = user?.memberId ?? '';
  const notesKey = memberId ? `/api/notes:${memberId}` : null;
  const { data: notes = [], error, loading } = useQuery<FamilyNote[]>(notesKey, () => api.get('/api/notes'), { staleTime: 10_000, refetchInterval: 30_000 });
  // Nobody finds a note that only the wall screen can open.
  const onWall = user?.role === 'kiosk';
  const [localDraft, setDraft] = useState(() => emptyNote(memberId, onWall));
  const [filter, setFilter] = useState<Filter>('all');
  const [editorRevision, setEditorRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const savedDraft = !dirty && !saving && localDraft.id ? notes.find(note => note.id === localDraft.id) : undefined;
  const draft = savedDraft ?? localDraft;
  const canEdit = hasPermission('notes.edit');
  const mine = !draft.id || draft.createdBy === memberId;
  const canDelete = Boolean(draft.id) && (mine || user?.role === 'admin' || user?.role === 'parent');
  const canSave = Boolean(draft.id || draft.title.trim() || draft.content.trim() || (draft.drawing && draft.drawing !== '[]'));
  const visible = notes.filter((note) => inFilter(note, filter, memberId));

  useUnsavedWork(dirty && canEdit && canSave);

  function resetMessages() {
    setNotice('');
    setSaveError('');
  }

  // Moving to another note, or away from Notes, keeps what was written or drawn.
  const unsaved = useRef<FamilyNote | null>(null);
  useEffect(() => { unsaved.current = dirty && canEdit && canSave ? draft : null; });
  useEffect(() => () => {
    if (unsaved.current) void persist(unsaved.current).then(() => invalidateQueriesWithPrefix('/api/notes'), (err) => toastError(err, 'Your last note could not be saved.'));
  }, []);

  async function select(note: FamilyNote) {
    if (saving || (dirty && canSave && !(await save()))) return;
    setDraft(note);
    setDirty(false);
    setEditorOpen(true);
    resetMessages();
  }

  async function create() {
    if (saving || (dirty && canSave && !(await save()))) return;
    startBlank();
  }

  function startBlank() {
    setDraft(emptyNote(memberId, onWall));
    setDirty(false);
    setEditorRevision((revision) => revision + 1);
    setEditorOpen(true);
    resetMessages();
  }

  function updateDraft(changes: Partial<FamilyNote>) {
    setDraft({ ...draft, ...changes });
    setDirty(true);
    resetMessages();
  }

  async function save(current: FamilyNote = draft) {
    if (!canEdit || saving || !canSave || !notesKey) return false;
    setSaving(true);
    resetMessages();
    try {
      const saved = await persist(current);
      const cached = getQueryData<FamilyNote[]>(notesKey) ?? [];
      const updated = [saved, ...cached.filter((note) => note.id !== saved.id)];
      updated.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
      setQueryData(notesKey, updated);
      setDraft(saved);
      setDirty(false);
      if (!inFilter(saved, filter, memberId)) setFilter(saved.archived ? 'archived' : 'all');
      setNotice(saved.archived ? 'Saved to Archive' : saved.shared ? 'Saved for the family' : 'Saved to your account');
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save note.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!notesKey || !draft.id || !(await askConfirm(`Delete ${draft.title}?`, 'Delete', { message: draft.shared ? 'It goes away for the whole family. It cannot be undone.' : 'It cannot be undone.' }))) return;
    setSaving(true);
    resetMessages();
    try {
      await api.delete(`/api/notes/${draft.id}`);
      const cached = getQueryData<FamilyNote[]>(notesKey) ?? [];
      setQueryData(notesKey, cached.filter((note) => note.id !== draft.id));
      startBlank();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not delete note.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="notes-page" data-editing={editorOpen || undefined}>
      <header className="horizon-page-header">
        <h1 className="text-2xl font-bold">Notes</h1>
        <div>
          <Segmented<Filter> label="Which notes" name="notes-filter" options={[['all', 'All'], ['shared', 'Family'], ['mine', 'Mine'], ['archived', 'Archived']]} value={filter} onChange={(next) => { setFilter(next); setEditorOpen(false); }} />
          {canEdit && <button type="button" disabled={saving} onClick={create} aria-label="New note" className="hz-button hz-button--primary">＋ Note</button>}
        </div>
      </header>
      <div className="notes-body">
        <div className="notes-list">
          {error && <p className="p-3 text-sm text-negative">{notes.length ? 'Could not refresh notes.' : 'Could not load notes.'}</p>}
          {!error && !loading && visible.length === 0 && <p className="p-3 text-ink-muted">{filter === 'archived' ? 'Nothing is archived.' : 'No notes here yet.'}</p>}
          <ul>
            {visible.map((note) => (
              <li key={note.id}>
                <button type="button" disabled={saving} aria-current={draft.id === note.id || undefined} onClick={() => select(note)}>
                  <span><b>{note.title}</b>{note.pinned ? <em>Pinned</em> : <small>{!note.shared ? 'Only you' : note.createdBy === memberId ? 'You' : note.createdByName || 'Family'}</small>}</span>
                  {(note.content || note.drawing) && <span>{note.content || 'Drawing'}</span>}
                </button>
              </li>
            ))}
          </ul>
        </div>
        <section className="note-editor" aria-label="Note editor">
          <div className="note-heading">
            <button type="button" onClick={() => setEditorOpen(false)} aria-label="Show notes list" className="grid size-11 shrink-0 place-items-center rounded-control text-xl text-ink-muted md:hidden">←</button>
            <input value={draft.title} aria-label="Note title" disabled={!canEdit || saving} onChange={(event) => updateDraft({ title: event.target.value })} placeholder="Title" maxLength={160} />
            {!mine && <p>{draft.createdByName || 'Someone'}, shared with family</p>}
            {canEdit && <button type="button" disabled={saving} aria-pressed={draft.pinned} onClick={() => updateDraft({ pinned: !draft.pinned })} className="hz-button">Pin</button>}
            {canEdit && mine && <button type="button" disabled={saving} aria-pressed={draft.shared} onClick={() => updateDraft({ shared: !draft.shared })} className="hz-button">Share with family</button>}
          </div>
          <NoteText value={draft.content} disabled={!canEdit || saving} placeholder={canEdit ? 'Write here, or draw below…' : ''} onChange={(content) => updateDraft({ content })} />
          <DrawingPad key={`${draft.id}:${editorRevision}`} value={draft.drawing} disabled={!canEdit || saving} onChange={(drawing) => updateDraft({ drawing })}>
            {canEdit && (
              <div className="note-actions">
                {(saveError || notice) && <p role={saveError ? 'alert' : 'status'} className={saveError ? 'text-negative' : 'text-positive'}>{saveError || notice}</p>}
                {canDelete && <button type="button" disabled={saving} onClick={remove} className="hz-button hz-button--ghost text-negative">Delete</button>}
                {draft.id && <button type="button" disabled={saving} onClick={() => void save({ ...draft, archived: !draft.archived })} className="hz-button hz-button--ghost">{draft.archived ? 'Restore' : 'Archive'}</button>}
                <button type="button" disabled={saving || !canSave} onClick={() => void save()} className="hz-button hz-button--primary">{saving ? 'Saving…' : 'Save note'}</button>
              </div>
            )}
          </DrawingPad>
        </section>
      </div>
    </div>
  );
}

function inFilter(note: FamilyNote, filter: Filter, memberId: string) {
  if (filter === 'archived') return note.archived;
  return !note.archived && (filter !== 'shared' || note.shared) && (filter !== 'mine' || note.createdBy === memberId);
}

/** As tall as what is written in it. */
function NoteText({ value, disabled, placeholder, onChange }: { value: string; disabled: boolean; placeholder: string; onChange: (value: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    let width = 0;
    const fit = () => {
      if (field.clientWidth === width) return;
      width = field.clientWidth;
      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(field);
    return () => observer.disconnect();
  }, [value]);
  return <textarea ref={ref} rows={1} aria-label="Note content" className="note-text" value={value} disabled={disabled} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />;
}

function persist(note: FamilyNote) {
  const title = note.title.trim() || note.content.trim().split('\n', 1)[0].slice(0, 100) || 'Untitled note';
  const body = { title, content: note.content, drawing: note.drawing, pinned: note.pinned, archived: note.archived, shared: note.shared };
  if (!note.id) return api.post<FamilyNote>('/api/notes', body);
  return api.put<FamilyNote>(`/api/notes/${note.id}`, { ...body, updatedAt: note.updatedAt }).catch((error: unknown) => {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    // Someone saved it on another device first. Keep both.
    toast('This note was also changed on another device, so yours was saved as a copy.');
    return api.post<FamilyNote>('/api/notes', { ...body, title: `${title.slice(0, 150)} (copy)` });
  });
}
