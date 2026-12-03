import { useEffect, useMemo, useRef, useState } from 'react';
import { api, type FamilyMember, type FamilyNote } from '../api/client';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../lib/query';

type Point = { x: number; y: number };
type Stroke = { points: Point[]; color: string; width: number; erase?: boolean };
type Filter = 'all' | 'pinned' | 'mine' | 'archived';

const colors = ['#565be5', '#e45c72', '#20242c', '#15996b'];

function parseStrokes(raw: string): Stroke[] {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function DrawingCanvas({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<Stroke[]>(() => parseStrokes(value));
  const [color, setColor] = useState(colors[0]);
  const [eraser, setEraser] = useState(false);
  const [eraserSize, setEraserSize] = useState(28);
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
    setStrokes(next);
    onChange(JSON.stringify(next));
  };

  return (
    <div className="flex min-h-0 flex-1 gap-2.5 p-3">
      <div className="flex w-16 shrink-0 flex-col items-center gap-2 rounded-card border border-border-subtle bg-canvas/70 p-1.5">
        <button onClick={() => setEraser(false)} aria-label="Pen" className={`flex h-11 w-11 items-center justify-center rounded-control text-xl ${!eraser ? 'bg-brand/20 text-brand-soft' : 'text-ink-muted'}`}>✎</button>
        <button onClick={() => setEraser(true)} aria-label="Eraser" className={`flex h-11 w-11 items-center justify-center rounded-control ${eraser ? 'bg-brand/20 text-brand-soft' : 'text-ink-muted'}`}>
          <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m7 21-4-4a2 2 0 0 1 0-2.8L13.2 4a2 2 0 0 1 2.8 0l4 4a2 2 0 0 1 0 2.8L9.8 21Z" /><path d="m6.5 10.5 7 7M7 21h10" /></svg>
        </button>
        <button onClick={() => { const next = strokes.slice(0, -1); setStrokes(next); onChange(JSON.stringify(next)); }} aria-label="Undo" className="flex h-11 w-11 items-center justify-center rounded-control text-xl text-ink-muted">↶</button>
        <div className={`flex w-full flex-col items-center gap-1 transition-opacity ${eraser ? 'opacity-100' : 'pointer-events-none opacity-30'}`} title={`Eraser size: ${eraserSize}px`}>
          <span className="text-[9px] font-bold uppercase tracking-wide text-ink-faint">Size</span>
          <input aria-label="Eraser size" type="range" min="8" max="64" step="2" value={eraserSize} onChange={(event) => setEraserSize(Number(event.target.value))} className="h-20 w-5 cursor-pointer accent-brand" style={{ writingMode: 'vertical-lr', direction: 'rtl' }} />
          <span className="text-[10px] font-semibold text-ink-muted">{eraserSize}</span>
        </div>
        {colors.map((swatch) => <button key={swatch} onClick={() => { setColor(swatch); setEraser(false); }} aria-label={`Use ${swatch}`} className={`h-7 w-7 rounded-full border-[3px] ${color === swatch && !eraser ? 'border-white/70' : 'border-white/10'}`} style={{ background: swatch }} />)}
      </div>
      <div className="relative min-h-[320px] min-w-0 flex-1 overflow-hidden rounded-card bg-[#f7f1df] shadow-2xl" style={{ backgroundImage: 'linear-gradient(rgba(76,111,160,.15) 1px, transparent 1px)', backgroundSize: '100% 34px' }}>
        <span className="absolute bottom-0 left-14 top-0 w-px bg-rose-400/35" />
        {eraser && cursor && <span className="pointer-events-none absolute z-10 rounded-full border-2 border-slate-700/70 bg-white/20 shadow-sm" style={{ width: eraserSize, height: eraserSize, left: cursor.x - eraserSize / 2, top: cursor.y - eraserSize / 2 }} />}
        <canvas
          ref={canvasRef}
          className="absolute inset-0 h-full w-full touch-none cursor-crosshair"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            const rect = event.currentTarget.getBoundingClientRect();
            setCursor({ x: event.clientX - rect.left, y: event.clientY - rect.top });
            active.current = { points: [pointFor(event)], color, width: eraser ? eraserSize : 4, erase: eraser };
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

function emptyNote(userId: string): FamilyNote {
  return { id: '', title: '', content: '', drawing: '', createdBy: userId, createdByName: '', pinned: false, archived: false, assigneeIds: [], createdAt: '', updatedAt: '' };
}

export function Notes() {
  const { user, hasPermission } = useAuth();
  const { data: notes = [], error } = useQuery<FamilyNote[]>('/api/notes', () => api.get('/api/notes'), { staleTime: 10_000 });
  const { data: members = [] } = useQuery<FamilyMember[]>('/api/family', () => api.get('/api/family'), { staleTime: 60_000 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<FamilyNote | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [mode, setMode] = useState<'draw' | 'type'>('draw');
  const [saving, setSaving] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);

  const visible = useMemo(() => notes.filter((note) => {
    if (filter === 'archived') return note.archived;
    if (note.archived) return false;
    if (filter === 'pinned') return note.pinned;
    if (filter === 'mine') return note.createdBy === user?.memberId || note.assigneeIds.includes(user?.memberId ?? '');
    return true;
  }), [notes, filter, user?.memberId]);

  const select = (note: FamilyNote) => {
    setSelectedId(note.id);
    setDraft({ ...note, assigneeIds: [...note.assigneeIds] });
    setMode(note.drawing ? 'draw' : 'type');
    setEditorOpen(true);
  };

  const create = () => {
    if (!user) return;
    setSelectedId(null);
    setDraft(emptyNote(user.memberId));
    setMode('draw');
    setEditorOpen(true);
  };

  const save = async () => {
    if (!draft || !draft.title.trim()) return;
    setSaving(true);
    try {
      const body = { title: draft.title, content: draft.content, drawing: draft.drawing, pinned: draft.pinned, archived: draft.archived, assigneeIds: draft.assigneeIds };
      const saved = draft.id ? await api.put<FamilyNote>(`/api/notes/${draft.id}`, body) : await api.post<FamilyNote>('/api/notes', body);
      setSelectedId(saved.id);
      setDraft(saved);
      invalidateQuery('/api/notes');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!draft?.id || !window.confirm(`Delete “${draft.title}”?`)) return;
    await api.delete(`/api/notes/${draft.id}`);
    setDraft(null);
    setSelectedId(null);
    setEditorOpen(false);
    invalidateQuery('/api/notes');
  };

  const canEdit = hasPermission('notes.edit');

  return (
    <div className="flex h-full min-h-[640px] flex-col p-[var(--page-gutter)]">
      <header className="horizon-page-header mb-3 flex shrink-0 items-center justify-between gap-3">
        <div><p className="text-xs font-semibold uppercase tracking-[0.16em] text-ink-faint">Shared with the family</p><h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">Notes</h1></div>
        {canEdit && <button onClick={create} className="min-h-11 rounded-control bg-brand px-4 font-semibold text-white">＋ New note</button>}
      </header>
      <div className="grid min-h-0 flex-1 gap-[var(--dashboard-gap)] md:grid-cols-[minmax(260px,330px)_minmax(0,1fr)]">
        <aside className={`${editorOpen ? 'hidden md:flex' : 'flex'} min-h-0 flex-col rounded-card border border-border-subtle bg-panel p-3`}>
          <div className="mb-2 flex flex-wrap gap-1">
            {(['all', 'pinned', 'mine', 'archived'] as Filter[]).map((item) => <button key={item} onClick={() => setFilter(item)} className={`min-h-9 rounded-full px-3 text-xs font-semibold capitalize ${filter === item ? 'bg-brand/15 text-brand-soft' : 'text-ink-muted'}`}>{item === 'mine' ? 'For me' : item}</button>)}
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
            {error && <p className="p-4 text-negative">Could not load notes.</p>}
            {!error && visible.length === 0 && <div className="grid flex-1 place-items-center p-6 text-center text-sm text-ink-muted">No notes here yet.</div>}
            {visible.map((note) => (
              <button key={note.id} onClick={() => select(note)} className={`rounded-card border p-3 text-left transition-colors ${selectedId === note.id ? 'border-brand/60 bg-brand/10' : 'border-border-subtle bg-canvas/30 hover:bg-panel-hover'}`}>
                <div className="mb-2 flex items-center justify-between gap-2"><span className="text-[10px] font-bold uppercase tracking-[.12em] text-ink-faint">{note.assigneeIds.length ? `${note.assigneeIds.length} assigned` : 'Everyone'}</span>{note.pinned && <span className="text-warning">◆</span>}</div>
                <h2 className="font-semibold text-ink">{note.title}</h2>
                <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-ink-muted">{note.content || (note.drawing ? 'Drawing note' : 'Empty note')}</p>
                <p className="mt-2 text-[10px] text-ink-faint">{note.createdByName}</p>
              </button>
            ))}
          </div>
        </aside>

        <section className={`${editorOpen ? 'flex' : 'hidden md:flex'} min-h-0 flex-col overflow-hidden rounded-card border border-border-subtle bg-panel`}>
          {!draft ? <div className="grid flex-1 place-items-center p-8 text-center text-ink-muted"><div><div className="mb-3 text-4xl">✎</div><p>Select a note or create something new.</p></div></div> : <>
            <div className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border-subtle p-2.5">
              <button onClick={() => setEditorOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-control text-xl text-ink-muted md:hidden">←</button>
              <input value={draft.title} disabled={!canEdit} onChange={(event) => setDraft({ ...draft, title: event.target.value })} placeholder="Note title" className="min-w-0 flex-1 bg-transparent px-2 text-lg font-semibold text-ink outline-none placeholder:text-ink-faint" />
              <div className="flex rounded-control bg-panel-hover p-1"><button onClick={() => setMode('draw')} className={`min-h-9 rounded-lg px-3 text-xs font-semibold ${mode === 'draw' ? 'bg-panel-raised text-ink' : 'text-ink-muted'}`}>Draw</button><button onClick={() => setMode('type')} className={`min-h-9 rounded-lg px-3 text-xs font-semibold ${mode === 'type' ? 'bg-panel-raised text-ink' : 'text-ink-muted'}`}>Type</button></div>
            </div>
            {mode === 'draw' ? <DrawingCanvas key={`${draft.id}:${draft.updatedAt}`} value={draft.drawing} onChange={(drawing) => setDraft((current) => current ? { ...current, drawing } : current)} /> : <div className="min-h-0 flex-1 p-3"><textarea value={draft.content} disabled={!canEdit} onChange={(event) => setDraft({ ...draft, content: event.target.value })} placeholder="Write a note for your family…" className="h-full min-h-[320px] w-full resize-none rounded-card border border-border-subtle bg-canvas/45 p-4 text-base leading-7 text-ink outline-none focus:border-brand/60" /></div>}
            <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-border-subtle p-3">
              <div className="flex flex-wrap items-center gap-2"><span className="text-[10px] font-bold uppercase tracking-[.12em] text-ink-faint">Share with</span>{members.map((member) => { const on = draft.assigneeIds.includes(member.id); return <button key={member.id} disabled={!canEdit} title={member.name} onClick={() => setDraft({ ...draft, assigneeIds: on ? draft.assigneeIds.filter((id) => id !== member.id) : [...draft.assigneeIds, member.id] })} className={`flex h-9 min-w-9 items-center justify-center rounded-full border px-2 text-xs font-bold ${on ? 'border-brand bg-brand/20 text-brand-soft' : 'border-border text-ink-muted'}`}>{member.name.slice(0, 2)}</button>; })}<button disabled={!canEdit} onClick={() => setDraft({ ...draft, pinned: !draft.pinned })} className={`min-h-9 rounded-full border px-3 text-xs font-semibold ${draft.pinned ? 'border-warning/40 bg-warning/10 text-warning' : 'border-border text-ink-muted'}`}>◆ Pinned to Home</button></div>
              {canEdit && <div className="flex items-center gap-2">{draft.id && <button onClick={remove} className="min-h-11 rounded-control px-3 text-sm font-semibold text-negative">Delete</button>}<button onClick={() => setDraft({ ...draft, archived: !draft.archived })} className="min-h-11 rounded-control border border-border px-3 text-sm font-semibold text-ink-muted">{draft.archived ? 'Restore' : 'Archive'}</button><button disabled={saving || !draft.title.trim()} onClick={save} className="min-h-11 rounded-control bg-brand px-4 text-sm font-semibold text-white disabled:opacity-40">{saving ? 'Saving…' : 'Save note'}</button></div>}
            </footer>
          </>}
        </section>
      </div>
    </div>
  );
}
