import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '../../api/client';
import { MUSIC_CONTROL_PATH, MUSIC_SPEAKERS_PATH, musicActionBody, musicNowPlayingPath, selectMusicPlayerId, type MusicLibraryResponse, type MusicNowPlaying } from '../../api/music';
import { readStoredPlayer } from '../../api/musicStorage';
import { useAuth } from '../../contexts/AuthContext';
import { useMediaQuery } from '../../hooks/useIsMobile';
import { useServiceConnected } from '../../hooks/useServiceConnected';
import { invalidateQuery, useQuery } from '../../lib/query';
import { toastError } from '../../lib/toast';
import { ItemArtwork } from '../music/MusicParts';

/** What is playing, on every page but Music. It is gone while nothing plays, and where the menu leaves no room. */
export function MiniPlayer() {
  const { hasPermission } = useAuth();
  const connected = useServiceConnected();
  const roomy = useMediaQuery('(min-width: 82rem)');
  const { pathname } = useLocation();
  const shown = roomy && pathname !== '/music' && hasPermission('music.view') && connected('music');
  const [busy, setBusy] = useState(false);
  const { data: speakers } = useQuery<MusicLibraryResponse>(shown ? MUSIC_SPEAKERS_PATH : null, () => api.get(MUSIC_SPEAKERS_PATH), { staleTime: 300_000 });
  const player = selectMusicPlayerId(speakers?.players ?? [], readStoredPlayer());
  const path = shown && player ? musicNowPlayingPath(player) : null;
  const { data: now } = useQuery<MusicNowPlaying & { observedAt: number }>(path, async () => {
    const observedAt = performance.now(); // The Music page reads the same answer and counts on from here.
    return { ...await api.get<MusicNowPlaying>(path!), observedAt };
  }, { refetchInterval: 15_000 });
  if (!shown || !now?.track || (now.state !== 'playing' && now.state !== 'paused')) return null;

  const playing = now.state === 'playing';
  const press = async () => {
    setBusy(true);
    try {
      await api.post(MUSIC_CONTROL_PATH, musicActionBody(player, playing ? 'pause' : 'play'));
    } catch (err) {
      toastError(err, 'Could not reach the speaker. Try again.');
    } finally {
      if (path) invalidateQuery(path);
      setBusy(false);
    }
  };
  return (
    <section className="mini-player" aria-label="Now playing">
      <Link to="/music"><ItemArtwork src={now.artwork} /><span><b>{now.track}</b><small>{now.playerName}</small></span></Link>
      {hasPermission('music.control') && (
        <button type="button" aria-label={playing ? 'Pause' : 'Play'} disabled={busy} onClick={press}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={playing ? 'M7 5h4v14H7zm6 0h4v14h-4z' : 'M8 5v14l11-7z'} /></svg>
        </button>
      )}
    </section>
  );
}
