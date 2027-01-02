import { useState } from 'react';
import { api } from '../../api/client';
import { musicLibraryPath, musicPlaylistPath, type MusicLibraryItem, type MusicLibraryResponse } from '../../api/music';
import { setQueryData, useQuery } from '../../lib/query';
import { toastError } from '../../lib/toast';
import { Dialog } from '../ui/Dialog';
import { LoadError } from '../ui/States';
import { ItemArtwork } from './MusicParts';

const PAGE = 200;

/** Which playlists the family sees. Each switch saves by itself. */
export function PlaylistChooser({ onClose, onChange }: { onClose: () => void; onChange: () => void }) {
  const [find, setFind] = useState('');
  const [saving, setSaving] = useState('');
  const path = musicLibraryPath({ section: 'playlists', managePlaylists: true, sort: 'title', limit: PAGE });
  const { data, error, refetch } = useQuery<MusicLibraryResponse>(path, async () => {
    const first = await api.get<MusicLibraryResponse>(path);
    for (let last = first.playlists.length; last === PAGE;) {
      const next = await api.get<MusicLibraryResponse>(musicLibraryPath({ section: 'playlists', managePlaylists: true, sort: 'title', limit: PAGE, offset: first.playlists.length }));
      last = next.playlists.length;
      first.playlists.push(...next.playlists);
    }
    return first;
  });
  const term = find.trim().toLowerCase();
  const playlists = data?.playlists.filter(({ name }) => name.toLowerCase().includes(term)) ?? [];

  const show = async (item: MusicLibraryItem, shown: boolean) => {
    const address = musicPlaylistPath(item.uri);
    if (!data || !address) return;
    setSaving(item.uri);
    try {
      await api.put(address, { serverId: data.albumServerId, hidden: !shown });
      setQueryData(path, { ...data, playlists: data.playlists.map((other) => other.uri === item.uri ? { ...other, hidden: !shown } : other) });
      onChange();
    } catch (error) {
      toastError(error, 'Could not save the playlist.');
    } finally {
      setSaving('');
    }
  };

  return (
    <Dialog title="Choose playlists" description="Turn off the ones your family does not need here. They stay in Music Assistant." onClose={onClose}>
      {error && !data ? <LoadError what="the playlists" onRetry={refetch} /> : !data ? <p role="status" className="text-ink-muted">Loading playlists…</p> : (
        <>
          {data.playlists.length > 8 && <input type="search" aria-label="Find a playlist" placeholder="Find a playlist" value={find} onChange={(event) => setFind(event.target.value)} className="hz-input mb-2 w-full" />}
          <ul>
            {playlists.map((item) => (
              <li key={item.uri} className="border-t border-border-subtle first:border-0">
                <label className="flex min-h-14 cursor-pointer items-center gap-3 py-1.5">
                  <span className="size-11 shrink-0 overflow-hidden rounded-control"><ItemArtwork src={item.artwork} /></span>
                  <span className="min-w-0 flex-1 break-words font-medium">{item.name}</span>
                  <input type="checkbox" role="switch" className="hz-switch" checked={!item.hidden} disabled={saving !== '' || !musicPlaylistPath(item.uri)} onChange={(event) => void show(item, event.target.checked)} />
                </label>
              </li>
            ))}
          </ul>
          {playlists.length === 0 && <p className="text-ink-muted">{term ? 'No playlist has that name.' : 'There are no playlists in Music Assistant yet.'}</p>}
        </>
      )}
    </Dialog>
  );
}
