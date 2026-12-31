import { askDiscard } from '../../lib/confirm';
import { useUnsavedForm } from '../../lib/unsaved';
import { useEffect, useRef, useState } from 'react';
import { api } from '../../api/client';
import { MUSIC_SEARCH_MAX_CHARS, MUSIC_TOUCH_TARGET_CLASS, musicAlbumOverridePath, musicCardSubtitle, musicLibraryPath, type MusicLibraryItem, type MusicLibraryResponse } from '../../api/music';
import { useQuery } from '../../lib/query';
import { toJpegFile } from '../../lib/toJpeg';
import { Dialog } from '../ui/Dialog';

const PAGE_SIZE = 12;
const button = `${MUSIC_TOUCH_TARGET_CLASS} rounded-control bg-panel-raised px-3 text-sm font-medium text-ink hover:bg-panel-hover disabled:opacity-50`;

function Cover({ src, large = false }: { src?: string; large?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <div className={`${large ? 'size-28' : 'size-12'} grid shrink-0 place-items-center overflow-hidden rounded-lg bg-panel-raised text-ink-muted`}>
    {src && !failed ? <img src={src} alt="" className="size-full object-cover" onError={() => setFailed(true)} /> : <span aria-hidden="true">♪</span>}
  </div>;
}

function AlbumEditor({ item, serverId, online, saving, setSaving, back, onSaved }: {
  item: MusicLibraryItem; serverId: string; online: boolean; saving: boolean; setSaving: (value: boolean) => void;
  back: () => void; onSaved: () => void;
}) {
  const [hidden, setHidden] = useState(Boolean(item.hidden));
  const [cover, setCover] = useState<string | undefined>();
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const preview = cover === undefined ? item.artwork : cover || (item.customCover ? item.originalArtwork : item.artwork);
  const path = musicAlbumOverridePath(item.uri);
  const backButton = useRef<HTMLButtonElement>(null);
  useEffect(() => { backButton.current?.focus(); }, []);

  async function chooseCover(file: File) {
    setError('');
    setProcessing(true);
    try {
      const jpeg = await toJpegFile(file);
      if (jpeg.size > 2 * 1024 * 1024) throw new Error('Cover is too large. Choose a smaller image.');
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(jpeg);
      });
      setCover(dataUrl);
    } catch (err) {
      setError(err instanceof Error && err.message.startsWith('Cover is too large') ? err.message : 'Could not read this image. Try a JPEG or PNG.');
    } finally {
      setProcessing(false);
    }
  }

  const unchanged = hidden === Boolean(item.hidden) && (cover === undefined || (cover === '' && !item.customCover));
  useUnsavedForm(!unchanged);

  async function save() {
    if (!path || saving || processing || !online) return;
    setSaving(true);
    setError('');
    try {
      await api.put(path, { serverId, ...(hidden !== Boolean(item.hidden) ? { hidden } : {}), ...(cover !== undefined ? { cover: cover === '' ? '' : cover.split(',')[1] } : {}) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save album changes.');
    } finally {
      setSaving(false);
    }
  }

  return <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <button type="button" ref={backButton} className={`${button} justify-self-start`} disabled={saving} onClick={async () => { if (unchanged || await askDiscard()) back(); }}>← Back to albums</button>
    <div className="flex items-center gap-4">
      <Cover key={preview} src={preview} large />
      <div className="min-w-0">
        <h3 className="break-words text-lg font-semibold text-ink">{item.name}</h3>
        <p className="text-sm text-ink-muted">{musicCardSubtitle(item)}</p>
        <p className="text-sm text-ink-muted">{cover ? 'New cover preview' : cover === undefined && item.customCover ? 'Custom cover' : 'Original cover'}</p>
      </div>
    </div>
    <label className={`${MUSIC_TOUCH_TARGET_CLASS} flex cursor-pointer items-center gap-3 text-ink`}>
      <input type="checkbox" checked={hidden} onChange={(event) => setHidden(event.target.checked)} disabled={saving} className="size-5 accent-brand" />
      Hide this album from Albums and Favorites
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <label className={`${button} inline-flex cursor-pointer items-center focus-within:ring-2 focus-within:ring-brand`}>
        {processing ? 'Preparing cover…' : 'Choose cover image'}
        <input type="file" accept="image/*" className="sr-only" disabled={processing || saving || !online} onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) void chooseCover(file);
        }} />
      </label>
      {(cover !== '' && (item.customCover || cover)) && <button type="button" className={button} onClick={() => { setCover(item.customCover ? '' : undefined); setError(''); }} disabled={processing || saving}>Restore original cover</button>}
    </div>
    {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    {!online && <p role="status" className="text-sm text-ink-muted">Reconnect to save changes.</p>}
    <button type="submit" className={`${button} justify-self-end`} disabled={!path || !online || saving || processing || unchanged}>
      {saving ? 'Saving…' : 'Save changes'}
    </button>
  </form>;
}

export function AlbumManager({ online, initialSearch, onClose, onChange }: { online: boolean; initialSearch: string; onClose: () => void; onChange: () => void }) {
  const [draft, setDraft] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch);
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{ item: MusicLibraryItem; serverId: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const path = musicLibraryPath({ section: 'albums', manageAlbums: true, hiddenAlbums: hiddenOnly, search, sort: 'title', limit: PAGE_SIZE, offset: page ? page * PAGE_SIZE : undefined });
  const query = useQuery<MusicLibraryResponse>(path, () => api.get(path), { enabled: online });
  const items = query.data?.albums ?? [];
  const total = query.data?.totals?.albums;
  const hasNext = (page + 1) * PAGE_SIZE <= 10_000 && (total === undefined ? items.length === PAGE_SIZE : (page + 1) * PAGE_SIZE < total);

  useEffect(() => { if (!editing) searchInput.current?.focus(); }, [editing]);

  return <Dialog title="Manage albums" busy={saving} keepsTyping={editing !== null} onClose={onClose} className="[&_header>button]:size-12">
    {editing ? <AlbumEditor item={editing.item} serverId={editing.serverId} online={online} saving={saving} setSaving={setSaving}
      back={() => setEditing(null)} onSaved={() => { setNotice(`Saved changes to ${editing.item.name}.`); setEditing(null); setPage(0); onChange(); }} /> : <div className="grid gap-3">
      <p className="text-sm text-ink-muted">Hide albums or replace their covers for your household in Horizon. This doesn’t change Music Assistant.</p>
      <form role="search" className="flex gap-2" onSubmit={(event) => { event.preventDefault(); setSearch(draft.trim()); setPage(0); setNotice(''); }}>
        <input ref={searchInput} type="search" aria-label="Find albums to manage" placeholder="Find an album" maxLength={MUSIC_SEARCH_MAX_CHARS} value={draft}
          onChange={(event) => { setDraft(event.target.value); if (!event.target.value) { setSearch(''); setPage(0); } }}
          className={`${MUSIC_TOUCH_TARGET_CLASS} min-w-0 flex-1 rounded-control border border-line bg-panel px-3 text-ink`} />
        <button className={button} disabled={!online}>Search</button>
      </form>
      <div role="group" aria-label="Album visibility filter" className="flex gap-2">
        {([false, true] as const).map((hidden) => <button key={String(hidden)} type="button" aria-pressed={hidden === hiddenOnly}
          className={`${button} aria-pressed:ring-2 aria-pressed:ring-brand`} onClick={() => { setHiddenOnly(hidden); setPage(0); setNotice(''); }}>
          {hidden ? 'Hidden only' : 'All albums'}
        </button>)}
      </div>
      {notice && <p role="status" className="text-sm text-ink">{notice}</p>}
      {!online ? <p role="status" className="text-sm text-ink-muted">Reconnect to manage albums.</p> : query.loading ? <p role="status">Loading albums…</p> : query.error ? <div role="alert" className="flex items-center gap-3 text-negative"><p>{query.error.message}</p><button type="button" className={button} onClick={query.refetch}>Try again</button></div> : items.length ? (
        <ul aria-label="Albums to manage" className="max-h-[38dvh] overflow-y-auto">
          {items.map((item) => <li key={item.uri} className="border-b border-line last:border-0">
            <button type="button" className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 py-2 text-left hover:bg-panel-hover disabled:opacity-60"
              disabled={!query.data?.albumServerId || !musicAlbumOverridePath(item.uri)} onClick={() => { const serverId = query.data?.albumServerId; if (serverId) { setNotice(''); setEditing({ item, serverId }); } }}>
              <Cover key={item.artwork} src={item.artwork} />
              <span className="min-w-0 flex-1"><span className="block break-words font-medium text-ink">{item.name}</span>
                <span className="block text-sm text-ink-muted">{[musicCardSubtitle(item), item.hidden && 'Hidden', item.customCover && 'Custom cover'].filter(Boolean).join(' · ')}</span></span>
              <span className="shrink-0 text-sm text-ink" aria-hidden="true">Edit ›</span>
            </button>
          </li>)}
        </ul>
      ) : <p className="text-sm text-ink-muted">{search ? 'No matching albums.' : hiddenOnly ? 'No hidden albums.' : 'No albums in Music Assistant yet.'}</p>}
      {(page > 0 || hasNext) && <div className="flex items-center justify-end gap-2">
        <button type="button" className={button} disabled={!online || page === 0 || query.loading} onClick={() => setPage(page - 1)}>Previous</button>
        <button type="button" className={button} disabled={!online || !hasNext || query.loading} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </div>}
  </Dialog>;
}
