import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { api, ApiError, type FamilyNote } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { askConfirm } from '../lib/confirm';
import { getQueryData, invalidateQueriesWithPrefix, setQueryData, useQuery } from '../lib/query';
import { useUnsavedWork } from '../lib/unsaved';
import { toast, toastError } from '../lib/toast';

type Point = { x: number; y: number };
type Stroke = { points: Point[]; color: string; width: number; erase?: boolean };
type Filter = 'all' | 'shared' | 'pinned' | 'archived';

const colorNames = ['Black', 'Indigo', 'Blue', 'Teal', 'Green', 'Olive', 'Gold', 'Orange', 'Pink', 'Purple'];
const colors = ['#20242c', '#565be5', '#1876c8', '#088c96', '#15996b', '#68952e', '#c18d00', '#d76925', '#e45c72', '#8c3eb1'];

function parseStrokes(raw: string): Stroke[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function PenColorWheel({ onColor, onClose }: { onColor: (color: string) => void; onClose: () => void }) {
  const [hue, setHue] = useState(0);
  const [saturation, setSaturation] = useState(100);
  const [lightness, setLightness] = useState(50);

  function update(h: number, s: number, l: number) {
    setHue(h);
    setSaturation(s);
    setLightness(l);
    onColor(`hsl(${h} ${s}% ${l}%)`);
  }

  const choose = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left - rect.width / 2) / (rect.width / 2);
    const y = (event.clientY - rect.top - rect.height / 2) / (rect.height / 2);
    const angle = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
    update(Math.round(angle) % 360, Math.round(Math.min(1, Math.hypot(x, y)) * 100), lightness);
  };

  const angle = hue * Math.PI / 180;
  return (
    <div role="group" aria-label="Custom pen color" className="absolute left-16 top-2 z-20 w-44 space-y-2 rounded-control border border-border bg-panel p-2.5 shadow-xl">
      <div className="flex items-center justify-between gap-2">
        <b className="text-xs text-ink">Pen color</b>
        <button type="button" onClick={onClose} aria-label="Close color picker" className="grid size-11 place-items-center rounded-control text-ink-muted hover:bg-panel-hover">×</button>
      </div>
      <div aria-hidden="true" className="note-color-wheel relative mx-auto size-28 touch-none rounded-full" style={{ '--wheel-lightness': `${lightness}%` } as CSSProperties}
        onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); choose(event); }}
        onPointerMove={(event) => { if (event.buttons === 1) choose(event); }}>
        <i className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_black]" style={{
          left: `${50 + Math.sin(angle) * saturation * 0.48}%`, top: `${50 - Math.cos(angle) * saturation * 0.48}%`,
        }} />
      </div>
      <label className="block text-2xs text-ink-muted">Hue<input className="block w-full accent-brand" type="range" min="0" max="359" value={hue} onChange={(event) => update(Number(event.target.value), saturation, lightness)} /></label>
      <label className="block text-2xs text-ink-muted">Saturation<input className="block w-full accent-brand" type="range" min="0" max="100" value={saturation} onChange={(event) => update(hue, Number(event.target.value), lightness)} /></label>
      <label className="block text-2xs text-ink-muted">Lightness<input className="block w-full accent-brand" type="range" min="0" max="100" value={lightness} onChange={(event) => update(hue, saturation, Number(event.target.value))} /></label>
    </div>
  );
}

function DrawingCanvas({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const strokes = useMemo(() => parseStrokes(value), [value]);
  const [color, setColor] = useState(colors[0]);
  const [eraser, setEraser] = useState(false);
  const [eraserSize, setEraserSize] = useState(28);
  const [penSize, setPenSize] = useState(4);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const active = useRef<Stroke | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(rect.width * ratio));
      canvas.height = Math.max(1, Math.round(rect.height * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.scale(ratio, ratio);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const stroke of strokes) {
        if (stroke.points.length < 1) continue;
        ctx.save();
        ctx.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
        ctx.strokeStyle = stroke.color;
        ctx.lineWidth = stroke.width;
        ctx.beginPath();
        stroke.points.forEach((point, index) => {
          const x = point.x * rect.width;
          const y = point.y * rect.height;
          if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        if (stroke.points.length === 1) ctx.lineTo(stroke.points[0].x * rect.width + 0.1, stroke.points[0].y * rect.height + 0.1);
        ctx.stroke();
        ctx.restore();
      }
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [strokes]);

  const pointFor = (event: React.PointerEvent<HTMLCanvasElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
  };

  const finish = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!active.current) return;
    active.current.points.push(pointFor(event));
    const next = [...strokes, active.current];
    active.current = null;
    onChange(JSON.stringify(next));
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 gap-2 p-2">
      <div className="flex w-25 shrink-0 flex-col items-center gap-1 overflow-y-auto rounded-control border border-border-subtle bg-canvas/70 p-1">
        <button onClick={() => { setEraser(false); setPickerOpen(false); }} aria-label="Pen" aria-pressed={!eraser} className={`flex size-11 shrink-0 items-center justify-center rounded-control text-xl ${!eraser ? 'bg-brand/20 text-brand-soft' : 'text-ink-muted'}`}>✎</button>
        <button onClick={() => { setEraser(true); setPickerOpen(false); }} aria-label="Eraser" aria-pressed={eraser} className={`flex size-11 shrink-0 items-center justify-center rounded-control ${eraser ? 'bg-brand/20 text-brand-soft' : 'text-ink-muted'}`}>
          <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 21-4-4a2 2 0 0 1 0-2.8L13.2 4a2 2 0 0 1 2.8 0l4 4a2 2 0 0 1 0 2.8L9.8 21Z" /><path d="m6.5 10.5 7 7M7 21h10" /></svg>
        </button>
        <button onClick={() => { const next = strokes.slice(0, -1); onChange(JSON.stringify(next)); }} aria-label="Undo" className="flex size-11 shrink-0 items-center justify-center rounded-control text-xl text-ink-muted">↶</button>
        <div className="flex shrink-0 flex-col items-center gap-1 py-1">
          <span className="text-xs text-ink-muted">{eraser ? 'Eraser' : 'Pen'} size</span>
          <input key={eraser ? 'eraser-size' : 'pen-size'} aria-label={eraser ? 'Eraser size' : 'Pen size'} type="range" min={eraser ? 8 : 1} max={eraser ? 64 : 24} value={eraser ? eraserSize : penSize} onChange={(event) => (eraser ? setEraserSize : setPenSize)(Number(event.target.value))} className="h-24 w-8 cursor-pointer accent-brand" style={{ writingMode: 'vertical-lr', direction: 'rtl' }} />
          <span className="text-xs text-ink-muted">{eraser ? eraserSize : penSize}</span>
        </div>
        <div className="grid shrink-0 grid-cols-2 gap-1">
          {colors.map((swatch, index) => <button key={swatch} type="button" onClick={() => { setColor(swatch); setEraser(false); setPickerOpen(false); }} aria-label={colorNames[index]} aria-pressed={color === swatch && !eraser} className={`size-10 rounded-full border-3 ${color === swatch && !eraser ? 'border-white' : 'border-white/15'}`} style={{ background: swatch }} />)}
        </div>
        <button type="button" aria-label="Open custom color wheel" aria-expanded={pickerOpen} onClick={() => { setEraser(false); setPickerOpen(!pickerOpen); }} className="note-color-wheel my-1 size-11 shrink-0 rounded-full border border-white/20" />
      </div>
      {pickerOpen && <PenColorWheel onColor={setColor} onClose={() => setPickerOpen(false)} />}
      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden rounded-card bg-[#f7f1df] shadow-2xl" style={{ backgroundImage: 'linear-gradient(rgba(76,111,160,.15) 1px, transparent 1px)', backgroundSize: '100% 34px' }}>
        <span className="absolute bottom-0 left-14 top-0 w-px bg-rose-400/35" />
        {eraser && cursor && <span className="pointer-events-none absolute z-10 rounded-full border-2 border-slate-700/70 bg-white/20 shadow-sm" style={{ width: eraserSize, height: eraserSize, left: cursor.x - eraserSize / 2, top: cursor.y - eraserSize / 2 }} />}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full touch-none cursor-crosshair"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const rect = event.currentTarget.getBoundingClientRect();
            setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
            active.current = { points: [pointFor(event)], color, width: eraser ? eraserSize : penSize, erase: eraser };
          }}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
            if (!active.current) return;
            const next = pointFor(event);
            const previous = active.current.points[active.current.points.length - 1];
            active.current.points.push(next);
            const ctx = event.currentTarget.getContext('2d');
            if (!ctx) return;
            ctx.save();
            ctx.globalCompositeOperation = active.current.erase ? 'destination-out' : 'source-over';
            ctx.strokeStyle = active.current.color;
            ctx.lineWidth = active.current.width;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(previous.x * rect.width, previous.y * rect.height);
            ctx.lineTo(next.x * rect.width, next.y * rect.height);
            ctx.stroke();
            ctx.restore();
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
          onPointerEnter={(event) => { const rect = event.currentTarget.getBoundingClientRect(); setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top }); }}
          onPointerLeave={() => { if (!active.current) setCursor(null); }}
        />
      </div>
    </div>
  );
}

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
  const [mode, setMode] = useState<'draw' | 'type'>('draw');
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
  const visible = notes.filter((note) => filter === 'archived' ? note.archived : !note.archived && (filter !== 'pinned' || note.pinned) && (filter !== 'shared' || note.shared));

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
    setMode(note.drawing && note.drawing !== '[]' ? 'draw' : 'type');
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
    setMode('draw');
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
      setFilter(saved.archived ? 'archived' : filter === 'pinned' && saved.pinned ? 'pinned' : filter === 'shared' && saved.shared ? 'shared' : 'all');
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
    <div className="flex h-full min-h-[24rem] flex-col gap-2 p-2 sm:px-[var(--page-gutter)]">
      <h1 className="sr-only">Notes</h1>
      <div className="grid min-h-0 flex-1 gap-2 md:grid-cols-[clamp(10rem,18vw,14rem)_minmax(0,1fr)]">
        <aside className={`${editorOpen ? 'hidden md:flex' : 'flex'} min-h-0 flex-col rounded-control border border-border-subtle bg-panel p-2`}>
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <h2 className="font-semibold text-ink">Notes</h2>
            <span className="text-xs text-ink-muted">{user?.name}’s and shared</span>
            {canEdit && <button type="button" disabled={saving} onClick={create} className="min-h-11 rounded-control border border-brand/35 bg-brand/10 px-2 text-sm font-semibold text-brand-soft md:hidden">＋ New note</button>}
          </div>
          <div className="mb-2 flex flex-wrap gap-1" role="group" aria-label="Notes filter">
            {(['all', 'shared', 'pinned', 'archived'] as const).map((item) => <button type="button" key={item} aria-pressed={filter === item} onClick={() => setFilter(item)} className={`min-h-11 min-w-11 rounded-lg px-2 text-sm font-semibold capitalize ${filter === item ? 'bg-brand/15 text-brand-soft' : 'text-ink-muted'}`}>{item}</button>)}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
            {error && <p className="p-2 text-sm text-negative">{notes.length ? 'Could not refresh notes.' : 'Could not load notes.'}</p>}
            {!error && !loading && visible.length === 0 && <p className="p-2 text-sm text-ink-muted">No notes here yet.</p>}
            {visible.map((note) => (
              <button type="button" key={note.id} disabled={saving} onClick={() => select(note)} className={`min-h-11 shrink-0 rounded-control border px-2 py-2 text-left transition-colors ${draft.id === note.id ? 'border-brand/60 bg-brand/10' : 'border-border-subtle bg-canvas/30 hover:bg-panel-hover'}`}>
                <span className="block truncate text-sm font-semibold text-ink">{note.pinned && <span aria-label="Pinned" className="mr-1 text-warning">◆</span>}{note.title}</span>
                {note.shared && <span className="block truncate text-xs text-positive">{note.createdBy === memberId ? 'Shared with the family' : `Shared by ${note.createdByName || 'someone'}`}</span>}
                {(note.content || note.drawing) && <span className="block truncate text-xs text-ink-muted">{note.content || 'Drawing'}</span>}
              </button>
            ))}
          </div>
        </aside>
        <section className={`${editorOpen ? 'flex' : 'hidden md:flex'} min-h-0 flex-col overflow-hidden rounded-control border border-border-subtle bg-panel`} aria-label="Note editor">
          <div className="flex shrink-0 items-center gap-1 border-b border-border-subtle p-1.5 sm:gap-2">
            <button type="button" onClick={() => setEditorOpen(false)} aria-label="Show notes list" className="grid size-11 shrink-0 place-items-center rounded-control text-xl text-ink-muted md:hidden">←</button>
            <input value={draft.title} aria-label="Note title" disabled={!canEdit || saving} onChange={(event) => updateDraft({ title: event.target.value })} placeholder="Note title" maxLength={160} className="min-h-11 min-w-0 flex-1 rounded-control border border-border-subtle bg-canvas/45 px-2 text-base font-semibold text-ink placeholder:text-ink-muted" />
            <div className="flex rounded-control bg-panel-hover p-0.5">
              {(['draw', 'type'] as const).map((item) => <button type="button" key={item} aria-pressed={mode === item} onClick={() => setMode(item)} className={`min-h-11 rounded-lg px-2 text-sm font-semibold capitalize ${mode === item ? 'bg-panel-raised text-ink' : 'text-ink-muted'}`}>{item}</button>)}
            </div>
            {canEdit && <button type="button" disabled={saving} onClick={create} aria-label="New note" className="min-h-11 shrink-0 rounded-control border border-brand/35 bg-brand/10 px-2 text-sm font-semibold text-brand-soft hover:bg-brand/20"><span aria-hidden="true">＋</span><span className="hidden sm:inline"> New note</span></button>}
          </div>
          {mode === 'draw' ? (
            <div className={`flex min-h-0 flex-1 ${!canEdit || saving ? 'pointer-events-none' : ''}`} inert={!canEdit || saving}>
              <DrawingCanvas key={`${draft.id}:${editorRevision}`} value={draft.drawing} onChange={(drawing) => updateDraft({ drawing })} />
            </div>
          ) : (
            <div className="min-h-0 flex-1 p-2">
              <textarea aria-label="Note content" value={draft.content} disabled={!canEdit || saving} onChange={(event) => updateDraft({ content: event.target.value })} placeholder={draft.shared ? 'Write a note for the family…' : 'Write a private note…'} className="h-full w-full resize-none rounded-control border border-border-subtle bg-canvas/45 p-3 text-base text-ink outline-none focus:border-brand/60" />
            </div>
          )}
          {(saveError || notice) && <p role={saveError ? 'alert' : 'status'} className={`px-2 pb-1 text-sm ${saveError ? 'text-negative' : 'text-positive'}`}>{saveError || notice}</p>}
          {canEdit && (
            <footer className="flex shrink-0 flex-wrap justify-between gap-1 border-t border-border-subtle p-1.5 sm:gap-2">
              <div className="flex flex-wrap items-center gap-1">
              <button type="button" disabled={saving} aria-pressed={draft.pinned} onClick={() => updateDraft({ pinned: !draft.pinned })} className={`min-h-11 rounded-control px-2 text-sm font-semibold ${draft.pinned ? 'bg-warning/15 text-warning' : 'text-ink-muted'}`}>Pin in Notes</button>
              {mine
                ? <button type="button" disabled={saving} aria-pressed={draft.shared} onClick={() => updateDraft({ shared: !draft.shared })} className={`min-h-11 rounded-control px-2 text-sm font-semibold ${draft.shared ? 'bg-positive/15 text-positive' : 'text-ink-muted'}`}>Share with family</button>
                : <span className="self-center px-2 text-sm text-ink-muted">Shared by {draft.createdByName || 'someone'}</span>}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                {canDelete && <button type="button" disabled={saving} onClick={remove} className="min-h-11 px-2 text-sm font-semibold text-negative">Delete</button>}
                {draft.id && <button type="button" disabled={saving} onClick={() => void save({ ...draft, archived: !draft.archived })} className="min-h-11 px-2 text-sm font-semibold text-ink-muted">{draft.archived ? 'Restore' : 'Archive'}</button>}
                <button type="button" disabled={saving || !canSave} onClick={() => void save()} className="min-h-11 rounded-control bg-brand-strong px-3 text-sm font-semibold text-white disabled:opacity-50">{saving ? 'Saving…' : 'Save note'}</button>
              </div>
            </footer>
          )}
        </section>
      </div>
    </div>
  );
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
