import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { api, type FamilyMember } from '../../api/client';
import { invalidateQueriesWithPrefix, invalidateQuery } from '../../lib/query';

const COLORS = ['#f38ba8', '#89b4fa', '#a6e3a1', '#f9e2af', '#f5c2e7', '#fab387', '#94e2d5', '#cba6f7'];
const PREVIEW_SIZE = 300;
const OUTPUT_SIZE = 256;

function getAge(birthday: string): number | null {
  if (!birthday) return null;
  const birth = new Date(birthday + 'T00:00:00');
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const m = today.getMonth() - birth.getMonth();
  if (m < 0 || (m === 0 && today.getDate() < birth.getDate())) age--;
  return age;
}

interface Point {
  x: number;
  y: number;
}

interface PreviewRect extends Point {
  width: number;
  height: number;
}

function cropImageToBlob(image: HTMLImageElement, crop: PreviewRect, frame: PreviewRect): Promise<Blob | null> {
  const canvas = document.createElement('canvas');
  canvas.width = OUTPUT_SIZE;
  canvas.height = OUTPUT_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);

  const sourceScaleX = image.naturalWidth / frame.width;
  const sourceScaleY = image.naturalHeight / frame.height;
  ctx.drawImage(
    image,
    (crop.x - frame.x) * sourceScaleX,
    (crop.y - frame.y) * sourceScaleY,
    crop.width * sourceScaleX,
    crop.height * sourceScaleY,
    0, 0, OUTPUT_SIZE, OUTPUT_SIZE,
  );
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
}

function previewPercent(value: number) {
  return `${(value / PREVIEW_SIZE) * 100}%`;
}

function previewStyle(rect: PreviewRect) {
  return {
    left: previewPercent(rect.x),
    top: previewPercent(rect.y),
    width: previewPercent(rect.width),
    height: previewPercent(rect.height),
  };
}

interface CropModalProps {
  imageSrc: string;
  imageEl: HTMLImageElement;
  onUpload: (blob: Blob) => void;
  onClose: () => void;
  uploading: boolean;
}

function AvatarCropModal({ imageSrc, imageEl, onUpload, onClose, uploading }: CropModalProps) {
  const [{ zoom, pan }, setTransform] = useState({ zoom: 1, pan: { x: 0, y: 0 } });
  const [dragging, setDragging] = useState(false);
  const pointer = useRef<(Point & { id: number }) | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const zoomId = useId();

  const fit = PREVIEW_SIZE / Math.max(imageEl.naturalWidth, imageEl.naturalHeight);
  const fittedWidth = imageEl.naturalWidth * fit;
  const fittedHeight = imageEl.naturalHeight * fit;
  const cropSize = Math.min(fittedWidth, fittedHeight);
  const cropStart = (PREVIEW_SIZE - cropSize) / 2;
  const crop = { x: cropStart, y: cropStart, width: cropSize, height: cropSize };

  const constrainPan = useCallback((position: Point, scale: number) => {
    const limitX = (fittedWidth * scale - cropSize) / 2;
    const limitY = (fittedHeight * scale - cropSize) / 2;
    return {
      x: Math.max(-limitX, Math.min(position.x, limitX)),
      y: Math.max(-limitY, Math.min(position.y, limitY)),
    };
  }, [cropSize, fittedHeight, fittedWidth]);

  const adjustZoom = useCallback((resolveZoom: (current: number) => number) => {
    setTransform((previous) => {
      const nextZoom = Math.max(1, Math.min(3, resolveZoom(previous.zoom)));
      const ratio = nextZoom / previous.zoom;
      const nextPan = constrainPan({ x: previous.pan.x * ratio, y: previous.pan.y * ratio }, nextZoom);
      return { zoom: nextZoom, pan: nextPan };
    });
  }, [constrainPan]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1);
      adjustZoom((current) => current - pixels * 0.002);
    };
    container.addEventListener('wheel', handleWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleWheel);
  }, [adjustZoom]);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || pointer.current) return;
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const previous = pointer.current;
    if (!previous || previous.id !== event.pointerId) return;
    const scale = PREVIEW_SIZE / event.currentTarget.getBoundingClientRect().width;
    const dx = (event.clientX - previous.x) * scale;
    const dy = (event.clientY - previous.y) * scale;
    pointer.current = { id: previous.id, x: event.clientX, y: event.clientY };
    setTransform(({ pan, zoom }) => ({
      zoom,
      pan: constrainPan({ x: pan.x + dx, y: pan.y + dy }, zoom),
    }));
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (pointer.current?.id !== event.pointerId) return;
    pointer.current = null;
    setDragging(false);
  };

  const width = fittedWidth * zoom;
  const height = fittedHeight * zoom;
  const frame = {
    x: (PREVIEW_SIZE - width) / 2 + pan.x,
    y: (PREVIEW_SIZE - height) / 2 + pan.y,
    width,
    height,
  };

  const handleSave = async () => {
    const blob = await cropImageToBlob(imageEl, crop, frame);
    if (blob) onUpload(blob);
  };

  return (
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center p-4" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-surface rounded-2xl w-full max-w-sm max-h-full overflow-y-auto p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-text-bright">Adjust Photo</h3>
          <button onClick={onClose} disabled={uploading} className="text-text-dim text-2xl leading-none min-w-[44px] min-h-[44px] flex items-center justify-center">×</button>
        </div>

        <div
          ref={containerRef}
          className="relative mx-auto aspect-square max-w-full touch-none select-none overflow-hidden rounded-xl bg-black/30"
          style={{ width: PREVIEW_SIZE, cursor: dragging ? 'grabbing' : 'grab' }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handlePointerUp}
        >
          <img
            src={imageSrc}
            alt="Crop preview"
            draggable={false}
            className="pointer-events-none absolute max-w-none"
            style={previewStyle(frame)}
          />
          <div
            className="absolute rounded-full pointer-events-none"
            style={{
              ...previewStyle(crop),
              boxShadow: '0 0 0 9999px rgba(0,0,0,0.55)',
              border: '2px solid rgba(255,255,255,0.7)',
            }}
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label htmlFor={zoomId} className="text-sm text-text-dim font-medium">Zoom</label>
            <span className="text-sm text-primary font-semibold">{Math.round(zoom * 100)}%</span>
          </div>
          <input
            type="range"
            id={zoomId}
            min={1}
            max={3}
            step={0.05}
            value={zoom}
            onChange={(event) => {
              const value = event.target.valueAsNumber;
              adjustZoom(() => value);
            }}
            className="w-full accent-primary"
          />
          <p className="text-text-dim text-xs mt-1">Drag to reposition. Scroll or slide to zoom.</p>
        </div>

        <div className="flex gap-2">
          <button
            onClick={handleSave}
            disabled={uploading}
            className="flex-1 bg-accent-green text-bg font-bold py-3 rounded-xl min-h-[48px] disabled:opacity-50"
          >
            {uploading ? 'Uploading...' : 'Save Avatar'}
          </button>
          <button onClick={onClose} disabled={uploading} className="px-4 py-3 rounded-xl text-text-dim font-medium min-h-[48px]">
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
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
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const isAdult = member.role === 'admin' || member.role === 'parent';

  const [cropSrc, setCropSrc] = useState<string | null>(null);
  const [cropImg, setCropImg] = useState<HTMLImageElement | null>(null);

  const handleFileSelect = (file: File) => {
    if (file.type && !file.type.startsWith('image/')) return;
    if (file.size > 10 * 1024 * 1024) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const src = e.target?.result as string;
      const img = new Image();
      img.onload = () => {
        setCropSrc(src);
        setCropImg(img);
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  };

  const handleCroppedUpload = async (blob: Blob) => {
    setUploading(true);
    try {
      const file = new File([blob], 'avatar.jpg', { type: 'image/jpeg' });
      const result = await api.upload('/api/uploads', file);
      setAvatarPreview(result.url);
      setCropSrc(null);
      setCropImg(null);
    } catch { /* ignore */ }
    setUploading(false);
  };

  const closeCropper = () => {
    if (uploading) return;
    setCropSrc(null);
    setCropImg(null);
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
          <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFileSelect(f); if (fileRef.current) fileRef.current.value = ''; }} />
          <button type="button" onClick={() => fileRef.current?.click()} className="relative group">
            {avatarPreview ? (
              <img src={avatarPreview} alt={member.name} className="w-20 h-20 rounded-full object-cover" />
            ) : (
              <div className="w-20 h-20 rounded-full flex items-center justify-center text-3xl font-bold text-bg" style={{ backgroundColor: color }}>
                {name[0] || '?'}
              </div>
            )}
            <div className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">
              <span className="text-white text-xs font-medium">Photo</span>
            </div>
          </button>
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

      {cropSrc && cropImg && (
        <AvatarCropModal
          imageSrc={cropSrc}
          imageEl={cropImg}
          onUpload={handleCroppedUpload}
          onClose={closeCropper}
          uploading={uploading}
        />
      )}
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

  const load = () => {
    api.get<FamilyMember[]>('/api/family').then(setMembers).catch(() => {});
  };

  useEffect(load, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');
    try {
      await api.post('/api/family', {
        name,
        role,
        color,
        username: role === 'parent' ? username.trim() : undefined,
        password: role === 'parent' ? password : undefined,
      });
      setName('');
      setUsername('');
      setPassword('');
      setShowForm(false);
      load();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not add member');
    }
  };

  const handleDelete = async (id: string) => {
    await api.delete(`/api/family/${id}`);
    invalidateQuery('/api/countdowns');
    invalidateQueriesWithPrefix('/api/friends-and-family');
    load();
  };

  return (
    <div className="bg-surface rounded-2xl p-5">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-text-bright">Family Members</h2>
        <button
          onClick={() => setShowForm(!showForm)}
          className="bg-primary text-white px-4 py-2 rounded-xl font-medium min-h-[48px] active:scale-95 transition-transform"
        >
          {showForm ? 'Cancel' : 'Add Member'}
        </button>
      </div>

      {showForm && (
        <form onSubmit={handleSubmit} className="space-y-4 mb-6 bg-surface-light rounded-xl p-4">
          <div>
            <label className="block text-sm text-text-dim mb-1">Name</label>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" required />
          </div>
          <div>
            <label className="block text-sm text-text-dim mb-1">Role</label>
            <div className="flex gap-2">
              {(['kid', 'parent'] as const).map((r) => (
                <button key={r} type="button" onClick={() => setRole(r)} className={`flex-1 py-3 rounded-lg font-medium capitalize transition-colors min-h-[48px] ${role === r ? 'bg-primary text-white' : 'bg-surface-lighter text-text-dim'}`}>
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
                <label className="block text-sm text-text-dim mb-1">Username</label>
                <input type="text" value={username} onChange={(e) => setUsername(e.target.value)} required autoComplete="off" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
              </div>
              <div>
                <label className="block text-sm text-text-dim mb-1">Password</label>
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={6} autoComplete="new-password" className="w-full bg-surface-lighter text-text-bright rounded-lg px-4 py-3 outline-none focus:ring-2 focus:ring-primary" />
                <p className="text-text-dim text-xs mt-1">They’ll sign in with this on their own phone or computer.</p>
              </div>
            </>
          )}
          {formError && <p className="text-accent-red text-sm">{formError}</p>}
          <button type="submit" className="w-full bg-accent-green text-bg font-bold py-3 rounded-xl min-h-[48px] active:scale-95 transition-transform">
            Add {role === 'kid' ? 'Kid' : 'Parent'}
          </button>
        </form>
      )}

      <div className="space-y-2">
        {members.map((m) => (
          <div key={m.id} className="flex items-center gap-3 bg-surface-light rounded-xl p-3">
            {m.avatarUrl ? (
              <img src={m.avatarUrl} alt={m.name} className="w-12 h-12 rounded-full object-cover" />
            ) : (
              <div className="w-12 h-12 rounded-full flex items-center justify-center text-xl font-bold text-bg" style={{ backgroundColor: m.color }}>
                {m.name[0]}
              </div>
            )}
            <div className="flex-1">
              <p className="text-text-bright font-medium">{m.name}</p>
              <p className="text-text-dim text-sm capitalize">
                {m.role === 'admin' ? 'adult (admin)' : m.role}
                {m.canLogin ? ' · can sign in' : ''}
                {m.birthday && ` · Age ${getAge(m.birthday)}`}
              </p>
            </div>
            <button onClick={() => setEditingMember(m)} className="text-primary-light text-sm px-3 py-2 min-h-[48px]">Edit</button>
            <button onClick={() => handleDelete(m.id)} className="text-accent-red text-sm px-3 py-2 min-h-[48px]">Remove</button>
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
