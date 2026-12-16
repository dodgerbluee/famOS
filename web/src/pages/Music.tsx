import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import {
  MUSIC_CONTROL_PATH,
  MUSIC_FAVORITES_LIMIT,
  MUSIC_LIBRARY_CACHE_MS,
  MUSIC_PAGE_SIZE,
  MUSIC_PLAY_PATH,
  MUSIC_SEARCH_DEBOUNCE_MS,
  MUSIC_SEEK_PATH,
  MUSIC_SEARCH_MAX_CHARS,
  MUSIC_SECTIONS,
  MUSIC_SORTS,
  MUSIC_STATUS_POLL_MS,
  MUSIC_TOUCH_TARGET_CLASS,
  MUSIC_VOLUME_COMMIT_MS,
  MUSIC_VOLUME_MAX,
  MUSIC_VOLUME_MIN,
  clearStoredAlbumListings,
  musicActionBody,
  musicAlbumListingKey,
  musicCardSubtitle,
  musicCountLabel,
  musicControlsDisabled,
  musicErrorMessage,
  musicErrorPanel,
  musicGridFit,
  musicHasNextPage,
  musicIsNotConfigured,
  musicLibraryPath,
  musicNowPlayingLines,
  musicNowPlayingPath,
  musicPlayBody,
  musicProgressPercent,
  musicSectionCount,
  musicSliderConfirmed,
  musicShowingRange,
  musicTimeLabel,
  musicView,
  musicVolumeBody,
  musicVolumeReadout,
  readStoredLibrary,
  readStoredMusicConnection,
  selectMusicPlayerId,
  writeStoredLibrary,
  writeStoredMusicConnection,
  type MusicCommandResponse,
  type MusicLibraryItem,
  type MusicLibraryResponse,
  type MusicNowPlaying,
  type MusicPlaybackAction,
  type MusicSectionId,
  type MusicSort,
} from '../api/music';
import { AlbumManager } from '../components/music/AlbumManager';
import { Select } from '../components/ui/Select';
import { useAuth } from '../contexts/AuthContext';
import { useShell } from '../contexts/ShellContext';
import { discardQueries, invalidateQuery, useQuery } from '../lib/query';

/**
 * The speaker a family member last chose. It only survives if the server still
 * approves it, so a removed speaker falls back to the default one on the next
 * visit instead of sending an id the server would refuse.
 */
const PLAYER_STORAGE_KEY = 'famos.music.player';

function readStoredPlayer(): string {
  try {
    return window.localStorage.getItem(PLAYER_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

function writeStoredPlayer(playerId: string) {
  try {
    window.localStorage.setItem(PLAYER_STORAGE_KEY, playerId);
  } catch {
    // A private browser keeps the choice for this page visit only.
  }
}

/**
 * Covers are square and the mockup packs twelve to a row on a wall panel, so
 * the grid is sized by the artwork and steps down as the screen narrows. Both
 * the listing and the loading skeleton use it, which is what keeps the page
 * from changing width under the reader while the first page arrives.
 */
const MUSIC_GRID_CLASS = 'music-page-grid grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 2xl:grid-cols-12';

/**
 * A cover, in the square shape Music Assistant stores it in: the image is
 * cropped from the centre rather than stretched, and an item with no artwork at
 * all keeps the same square and shows the note glyph, which is what holds the
 * grid's columns level. The corners are rounded here rather than on the card,
 * because the card has no background of its own to round.
 */
function ItemArtwork({ src, eager = false }: { src: string; eager?: boolean }) {
  const [failedSrc, setFailedSrc] = useState('');
  return (
    <span aria-hidden="true" className="relative grid aspect-square w-full place-items-center overflow-hidden rounded-xl bg-surface text-text-dim">
      <MusicNoteIcon className="size-1/3" />
      {src && failedSrc !== src && (
        <img src={src} alt="" decoding="async" loading={eager ? 'eager' : 'lazy'}
          className="absolute inset-0 size-full object-cover" onError={() => setFailedSrc(src)} />
      )}
    </span>
  );
}

function MusicNoteIcon({ className }: { className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

/**
 * The small glyph in front of a tab label. The mockup puts one on every tab,
 * and four labels of similar length are hard to tell apart at a glance on a
 * wall panel, which is what the shape is for.
 */
function SectionIcon({ section }: { section: MusicSectionId }) {
  const paths: Record<MusicSectionId, ReactNode> = {
    favorites: <path d="m12 2 3 6.2 6.8 1-4.9 4.8 1.1 6.8-6-3.2-6 3.2 1.1-6.8-4.9-4.8 6.8-1Z" />,
    playlists: (
      <>
        <path d="M8 5h13M8 12h13M8 19h13" />
        <path d="M3 5h.1M3 12h.1M3 19h.1" />
      </>
    ),
    albums: (
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="12" r="2.2" />
      </>
    ),
    artists: (
      <>
        <circle cx="12" cy="7" r="4" />
        <path d="M3 22v-2a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v2" />
      </>
    ),
  };
  return (
    <svg className="size-6 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[section]}
    </svg>
  );
}

function PagerArrow({
  direction,
  disabled,
  onTurn,
}: {
  direction: 'previous' | 'next';
  disabled: boolean;
  onTurn: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={direction === 'previous' ? 'Previous page' : 'Next page'}
      onClick={onTurn}
      disabled={disabled}
      className={`grid w-[3.4rem] ${MUSIC_TOUCH_TARGET_CLASS} place-items-center rounded-xl border music-pager-arrow transition-colors ${disabled ? 'text-text-dim/70' : 'text-text-bright hover:bg-surface-light'}`}
    >
      <svg
        className="h-6 w-6"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.9}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {direction === 'previous' ? <path d="M15 5l-7 7 7 7" /> : <path d="m9 5 7 7-7 7" />}
      </svg>
    </button>
  );
}

const MediaCard = memo(function MediaCard({
  item,
  albumLayout,
  disabled,
  starting,
  onPlay,
}: {
  item: MusicLibraryItem;
  albumLayout: boolean;
  disabled: boolean;
  starting: boolean;
  onPlay: (item: MusicLibraryItem) => void;
}) {
  const subtitle = starting ? 'Starting…' : musicCardSubtitle(item);
  return (
    // The play badge is decorative; the entire card is one touch target.
    <button
      type="button"
      aria-label={`Play ${item.name}`}
      disabled={disabled || starting}
      onClick={() => onPlay(item)}
      className={`group/card min-w-0 self-start text-left disabled:opacity-65 ${MUSIC_TOUCH_TARGET_CLASS}`}
    >
      <span className="music-cover relative mx-auto block" data-album={albumLayout}>
        <ItemArtwork src={item.artwork} />
        <span aria-hidden="true" className="music-cover-badge absolute grid place-items-center rounded-full bg-[#081929]/90 text-white group-hover/card:bg-brand-strong group-focus-visible/card:bg-brand-strong">
          {starting ? (
            <svg className="size-2/3 animate-spin text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 12a9 9 0 1 1-6.2-8.6" />
            </svg>
          ) : (
            <svg className="size-2/3" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </span>
      </span>
      {/* Cards are barely wider than a cover at the widest layout, so both
          lines are kept short and cut off with an ellipsis rather than
          wrapping and pushing the rows below them out of step. */}
      <span className="block h-[2.625rem] min-w-0 px-1.5 pt-1.5">
        <span className="block truncate text-sm leading-[1.15rem] font-semibold text-text-bright">{item.name}</span>
        {subtitle && <span className="block truncate text-sm text-text-dim">{subtitle}</span>}
      </span>
    </button>
  );
});

const SPEAKERS_KEY = musicLibraryPath({ section: 'players' });
const TRANSPORT = {
  previous: 'M5 5h2v14H5zm13 0L7 12l11 7z',
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h4v14H7zm6 0h4v14h-4z',
  stop: 'M5 5h14v14H5z',
  next: 'M17 5h2v14h-2zM6 5l11 7-11 7z',
};

// Keep an edited value through the command and any stale status polls. A
// bounded wait still lets the speaker win if it clamps the requested value.
function useMusicSlider(scope: string, observed: number | null, observedAt: number, commit: (value: number) => Promise<boolean>, tolerance = 0) {
  const [edit, setEdit] = useState<{ scope: string; value: number; acceptedAt?: number; previous?: number | null } | null>(null);
  const active = edit?.scope === scope ? edit : null;
  const pending = useRef<typeof edit>(null);
  const timer = useRef<number | null>(null);
  const dragging = useRef(false);

  const stopTimer = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };

  useEffect(() => () => {
    stopTimer();
    pending.current = null;
    dragging.current = false;
  }, [scope]);

  const acceptedAt = active?.acceptedAt;
  const confirmed = active !== null && acceptedAt !== undefined &&
    musicSliderConfirmed(active.value, acceptedAt, observed, observedAt, tolerance, active.previous);
  useEffect(() => {
    if (acceptedAt === undefined) return;
    const delay = confirmed ? 0 : Math.max(0, 15_000 - (performance.now() - acceptedAt));
    const timeout = window.setTimeout(() => setEdit((current) =>
      current?.scope === scope && current.acceptedAt === acceptedAt ? null : current), delay);
    return () => window.clearTimeout(timeout);
  }, [acceptedAt, confirmed, scope]);

  const flush = async () => {
    stopTimer();
    const next = pending.current;
    pending.current = null;
    if (!next || next.scope !== scope) return;
    const ok = await commit(next.value);
    const acceptedAt = performance.now();
    setEdit((current) => current === next ? (ok ? { ...next, acceptedAt, previous: observed } : null) : current);
  };
  const finish = () => { dragging.current = false; void flush(); };

  return {
    draft: confirmed ? null : active?.value ?? null,
    handlers: {
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const next = { scope, value: Number(event.target.value) };
        pending.current = next;
        setEdit(next);
        stopTimer();
        if (!dragging.current) timer.current = window.setTimeout(flush, MUSIC_VOLUME_COMMIT_MS);
      },
      onPointerDown: () => { dragging.current = true; stopTimer(); },
      onPointerUp: finish,
      onPointerCancel: finish,
      onBlur: finish,
    },
  };
}

export function Music() {
  const { user, hasPermission } = useAuth();
  const familyId = user?.familyId ?? '';
  const canControl = hasPermission('music.control');
  const canManageAlbums = hasPermission('settings.edit');
  const [managingAlbums, setManagingAlbums] = useState(false);
  const [albumsEdited, setAlbumsEdited] = useState(false);
  const [preferredPlayer, setPreferredPlayer] = useState(readStoredPlayer);
  const [section, setSection] = useState<MusicSectionId>('playlists');
  const [sort, setSort] = useState<MusicSort>('added');
  const [shuffleSeed, setShuffleSeed] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [busyKey, setBusyKey] = useState('');
  const [commandError, setCommandError] = useState('');
  const [{ page, pageSize, coverCap }, setPaging] = useState<{ page: number; pageSize: number; coverCap: number | null }>({ page: 0, pageSize: 0, coverCap: null });
  const [gridWindow, setGridWindow] = useState<HTMLDivElement | null>(null);
  const setPage = useCallback((page: number) => setPaging((current) => ({ ...current, page })), []);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [visible, setVisible] = useState(() => !document.hidden);
  const { musicSpeakerSlot } = useShell();
  const commandPending = useRef(false);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    const syncVisibility = () => setVisible(!document.hidden);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      document.removeEventListener('visibilitychange', syncVisibility);
    };
  }, []);

  const applySearch = useCallback((term: string) => {
    if (term === searchQuery) return;
    setSearchQuery(term);
    setPage(0);
  }, [searchQuery, setPage]);

  useEffect(() => {
    const timer = window.setTimeout(() => applySearch(searchDraft.trim()), MUSIC_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [applySearch, searchDraft]);

  // Measure the same cover and caption footprint CSS uses, including the
  // smaller cover on Albums. The footer always reserves its own space, so
  // showing pagination never changes the measured number of rows.
  useLayoutEffect(() => {
    if (!gridWindow) return;
    const probe = gridWindow.querySelector<HTMLElement>('.music-grid-probe');
    const card = probe?.firstElementChild;
    const cover = card?.firstElementChild;
    if (!probe || !card || !cover) return;
    const measure = () => {
      const grid = getComputedStyle(probe);
      const bounds = getComputedStyle(gridWindow);
      const columns = grid.gridTemplateColumns.trim().split(/\s+/).length;
      const height = gridWindow.getBoundingClientRect().height - parseFloat(bounds.paddingTop) - parseFloat(bounds.paddingBottom) - 0.5;
      const rowHeight = card.getBoundingClientRect().height;
      const coverHeight = cover.getBoundingClientRect().height;
      const gap = parseFloat(grid.rowGap);
      if (!rowHeight || height <= 0) return;
      const { rows, coverCap } = musicGridFit(height, coverHeight, rowHeight - coverHeight, gap);
      const size = Math.min(200, columns * rows);
      setPaging((current) => current.pageSize === size && current.coverCap === coverCap ? current : {
        pageSize: size,
        page: Math.floor(current.page * current.pageSize / size),
        coverCap,
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(gridWindow);
    observer.observe(card);
    return () => observer.disconnect();
  }, [gridWindow, section]);

  const gridStyle = coverCap === null ? undefined : { '--music-cover-cap': `${coverCap}px` } as CSSProperties;

  const searching = searchQuery !== '';
  const offset = page * pageSize;
  const libraryKey = musicLibraryPath({
    section,
    search: searchQuery,
    limit: section === 'favorites' ? MUSIC_FAVORITES_LIMIT : pageSize || MUSIC_PAGE_SIZE,
    sort,
    ...(section === 'albums' && sort === 'random' && shuffleSeed ? { shuffleSeed } : {}),
    ...(offset > 0 && section !== 'favorites' ? { offset } : {}),
  });
  const persistLibrary = page === 0 && !searching && sort === 'added';
  const refreshAlbums = section === 'albums' || section === 'favorites';
  const library = useQuery<MusicLibraryResponse>(libraryKey, () => api.get(libraryKey), {
    enabled: online && pageSize > 0,
    staleTime: MUSIC_LIBRARY_CACHE_MS,
    refetchInterval: refreshAlbums && visible ? MUSIC_LIBRARY_CACHE_MS : 0,
  });
  const speakers = useQuery<MusicLibraryResponse>(SPEAKERS_KEY, () => api.get(SPEAKERS_KEY), {
    enabled: online && visible,
    staleTime: MUSIC_LIBRARY_CACHE_MS,
    refetchInterval: MUSIC_LIBRARY_CACHE_MS,
  });
  const connection = speakers.data?.albumServerId || (!online ? readStoredMusicConnection(familyId) : '');
  const storedLibrary = useMemo(() => persistLibrary && !(albumsEdited && refreshAlbums) ? readStoredLibrary(libraryKey, familyId, connection) : null, [libraryKey, persistLibrary, albumsEdited, refreshAlbums, familyId, connection]);
  const storedSpeakers = useMemo(() => readStoredLibrary(SPEAKERS_KEY, familyId, connection), [familyId, connection]);
  const refreshLibrary = library.refetch;
  const refreshSpeakers = speakers.refetch;
  useEffect(() => {
    if (!refreshAlbums) return;
    const refresh = () => {
      if (!navigator.onLine || document.hidden) return;
      refreshLibrary();
      refreshSpeakers();
    };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [refreshAlbums, refreshLibrary, refreshSpeakers]);
  useEffect(() => {
    if (persistLibrary && library.data?.albumServerId) writeStoredLibrary(libraryKey, library.data, familyId, library.data.albumServerId);
  }, [libraryKey, library.data, persistLibrary, familyId]);
  useEffect(() => {
    if (musicIsNotConfigured(speakers.error)) writeStoredMusicConnection(familyId, '');
    else if (speakers.data?.albumServerId) {
      writeStoredMusicConnection(familyId, speakers.data.albumServerId);
      writeStoredLibrary(SPEAKERS_KEY, speakers.data, familyId, speakers.data.albumServerId);
    }
  }, [speakers.data, speakers.error, familyId]);

  const libraryData = library.data ?? storedLibrary;
  const playerData = speakers.data ?? storedSpeakers;
  const selectedPlayer = selectMusicPlayerId(playerData?.players ?? [], preferredPlayer);
  const statusKey = selectedPlayer ? musicNowPlayingPath(selectedPlayer) : null;
  const status = useQuery<MusicNowPlaying & { observedAt: number }>(statusKey, async () => {
    const observedAt = performance.now();
    const data = await api.get<MusicNowPlaying>(musicNowPlayingPath(selectedPlayer));
    return { ...data, observedAt };
  }, {
    enabled: online && visible,
    staleTime: MUSIC_STATUS_POLL_MS,
    refetchInterval: MUSIC_STATUS_POLL_MS,
  });

  const view = useMemo(() => musicView({
    online,
    configured: !musicIsNotConfigured(library.error),
    library: { playlists: [], albums: [], artists: [], ...libraryData, players: playerData?.players ?? [] },
    favorites: section === 'favorites' ? libraryData : null,
    favoritesError: section === 'favorites' ? library.error : null,
    nowPlaying: status.data ?? null,
    preferredPlayer,
    canControl,
  }), [online, library.error, libraryData, playerData, section, status.data, preferredPlayer, canControl]);
  const controlsDisabled = musicControlsDisabled(view, busyKey);

  const runCommand = useCallback(async (key: string, path: string, body: unknown) => {
    if (!view.controlsEnabled || !navigator.onLine || commandPending.current) return false;
    commandPending.current = true;
    setBusyKey(key);
    setCommandError('');
    try {
      await api.post<MusicCommandResponse>(path, body);
      return true;
    } catch (err) {
      setCommandError(musicErrorMessage(err));
      return false;
    } finally {
      if (statusKey) invalidateQuery(statusKey);
      commandPending.current = false;
      setBusyKey('');
    }
  }, [statusKey, view.controlsEnabled]);

  const playItem = useCallback((item: MusicLibraryItem) => (
    runCommand(item.uri, MUSIC_PLAY_PATH, musicPlayBody(selectedPlayer, item.uri))
  ), [runCommand, selectedPlayer]);

  const errorPanel = musicIsNotConfigured(library.error) || (speakers.error && !playerData)
    ? musicErrorPanel(library.error, libraryData)
    : null;
  const warning = commandError || (status.error && !status.data && musicErrorMessage(status.error)) ||
    (speakers.error && musicErrorMessage(speakers.error)) || (libraryData && library.error && musicErrorMessage(library.error));
  const speakerName = view.selectedPlayerName || 'your speaker';
  const nowPlaying = view.nowPlaying;
  const nowPlayingLines = musicNowPlayingLines(view);
  const volume = useMusicSlider(selectedPlayer, view.volume, status.data?.observedAt ?? 0, (value) =>
    runCommand('volume', MUSIC_CONTROL_PATH, musicVolumeBody(selectedPlayer, value)));
  const volumeValue = volume.draft ?? view.volume ?? MUSIC_VOLUME_MIN;
  const queueItemId = nowPlaying?.queueItemId;
  const seekable = Boolean(queueItemId && nowPlaying?.state === 'playing');
  const seek = useMusicSlider(JSON.stringify([selectedPlayer, queueItemId]), nowPlaying?.elapsed ?? null, status.data?.observedAt ?? 0, (position) =>
    seekable ? runCommand('seek', MUSIC_SEEK_PATH, { player: selectedPlayer, queueItemId, position }) : Promise.resolve(false), 5);
  const elapsed = seek.draft ?? nowPlaying?.elapsed ?? 0;
  const activeSection = MUSIC_SECTIONS.find((entry) => entry.id === section) ?? MUSIC_SECTIONS[0];
  const favorites = section === 'favorites';
  const items = favorites ? view.favorites.slice(offset, offset + pageSize) : (libraryData?.[section] ?? []);
  useEffect(() => {
    if (refreshAlbums && page > 0 && library.data && items.length === 0) setPage(0);
  }, [refreshAlbums, page, library.data, items.length, setPage]);
  const hasNext = pageSize > 0 && (favorites
    ? offset + pageSize < view.favorites.length
    : offset + pageSize <= 10_000 && musicHasNextPage(section, view, items.length, page, pageSize, searching));
  const canPage = page > 0 || hasNext;
  const showing = musicShowingRange(section, view, items, searching, page, pageSize);
  const progress = musicProgressPercent(elapsed, nowPlaying?.duration ?? 0);
  const playAction = view.playing ? 'pause' : 'play';
  const speakerPicker = view.players.length > 0 && (
    <div className="music-speaker-picker relative min-w-0">
      <svg className="pointer-events-none absolute inset-y-0 left-3 my-auto size-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="3"/><circle cx="12" cy="14" r="3"/><path d="M12 6h.01" strokeLinecap="round"/></svg>
      <Select aria-label="Speaker"
        className={`${MUSIC_TOUCH_TARGET_CLASS} music-speaker-select music-select-target`}
        value={selectedPlayer}
        disabled={view.offline || busyKey !== ''}
        onValueChange={(playerId) => {
          setPreferredPlayer(playerId);
          writeStoredPlayer(playerId);
        }}
      >
        {view.players.map((player) => <option key={player.id} value={player.id}>{player.name}{player.available ? '' : ' · offline'}</option>)}
      </Select>
    </div>
  );

  return (
    <div className="music-page">
      {managingAlbums && canManageAlbums && <AlbumManager online={online} initialSearch={searchQuery} onClose={() => setManagingAlbums(false)} onChange={() => {
        clearStoredAlbumListings(familyId, library.data?.albumServerId ?? connection);
        setAlbumsEdited(true);
        setPage(0);
        discardQueries(musicAlbumListingKey);
      }} />}
      <header className="music-heading flex shrink-0 items-center gap-2 sm:gap-3">
        <span aria-hidden="true" className="music-mark grid size-7 shrink-0 place-items-center rounded-lg text-white sm:size-9">
          <MusicNoteIcon className="size-[1.125rem]" />
        </span>
        <h1 className="music-title text-lg leading-none font-bold sm:text-[1.375rem]">Music</h1>
        {view.offline && <span role="status" className="text-sm text-text-dim">Offline — controls are paused</span>}
        {musicSpeakerSlot ? createPortal(speakerPicker, musicSpeakerSlot) : speakerPicker}
      </header>

      {errorPanel ? (
        <section role="alert" className="music-library flex flex-col items-start gap-3 p-6">
          <h2 className="text-lg font-semibold text-text-bright">{errorPanel === 'not-configured' ? 'Music is not set up for this household' : 'Music is unavailable right now'}</h2>
          <p className="text-sm text-text-dim">{musicErrorMessage(library.error)}</p>
          <button type="button" onClick={() => { library.refetch(); speakers.refetch(); }}
            className={`rounded-control bg-surface-light px-4 text-sm ${MUSIC_TOUCH_TARGET_CLASS}`}
          >Try again</button>
        </section>
      ) : (
        <>
          <div className="music-toolbar">
            <form role="search" className="relative min-w-0" onSubmit={(event) => { event.preventDefault(); applySearch(searchDraft.trim()); }}>
              <label className="sr-only" htmlFor="music-search">Search playlists, albums, and artists</label>
              <svg className="pointer-events-none absolute left-6 top-1/2 size-6 -translate-y-1/2 text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
              <input id="music-search" type="search" placeholder="Search playlists, albums, and artists" value={searchDraft} maxLength={MUSIC_SEARCH_MAX_CHARS} disabled={view.offline} onChange={(event) => setSearchDraft(event.target.value)}
                className={`${MUSIC_TOUCH_TARGET_CLASS} music-search h-[3.375rem] w-full rounded-[1.05rem] pl-14 pr-3 text-base text-text-bright placeholder:text-text-dim sm:pl-[4.15rem] sm:text-lg`}
              />
            </form>
            <div role="group" aria-label="Library sections" className="music-tabs grid grid-cols-4">
              {MUSIC_SECTIONS.map((entry) => (
                <button key={entry.id} type="button" aria-pressed={section === entry.id} onClick={() => { if (section !== entry.id) { setSection(entry.id); setPage(0); } }}
                  className={`music-tab flex ${MUSIC_TOUCH_TARGET_CLASS} items-center justify-center gap-1.5 rounded-[0.9rem] px-1 text-xs font-medium text-white transition-colors sm:gap-3 sm:text-lg`}
                >
                  <SectionIcon section={entry.id} />{entry.label}
                </button>
              ))}
            </div>
          </div>

          {warning && <p role="alert" className="music-notice text-sm text-negative">{warning}</p>}
          {refreshAlbums && libraryData?.albumsTruncated && <p role="status" className="music-notice text-sm text-text-dim">This album list is limited. Search to find more albums.</p>}
          {!canControl && <p className="music-notice text-sm text-text-dim">This screen can browse the library, but only an adult can start playback or change the volume.</p>}

          <section aria-labelledby="music-section-heading" className="music-library" aria-busy={library.loading}>
            <div className="music-library-heading flex flex-wrap items-center justify-between gap-x-3">
              <div className="flex min-w-0 items-baseline gap-3 sm:gap-5">
                <h2 id="music-section-heading" className="text-xl leading-tight font-bold text-text-bright sm:text-[1.625rem]">{activeSection.label}</h2>
                {libraryData && <span className="text-sm text-text-dim sm:text-base">{musicCountLabel(musicSectionCount(section, view, favorites ? view.favorites.length : items.length, searching))}</span>}
              </div>
              <div className="flex items-center gap-1 text-sm sm:text-base">
                {section === 'albums' && canManageAlbums && <button type="button" disabled={!online} onClick={() => setManagingAlbums(true)}
                  className={`${MUSIC_TOUCH_TARGET_CLASS} shrink-0 rounded-control px-2 text-xs font-medium text-text-bright hover:bg-surface-light disabled:opacity-50 sm:px-3 sm:text-sm`}
                >
                  Manage albums
                </button>}
                <span className="text-text-dim">Sort:</span>
                <Select aria-label="Sort the listing" value={sort} disabled={view.offline} onValueChange={(value) => {
                  setSort(value as MusicSort); setPage(0);
                  if (value === 'random') setShuffleSeed(crypto.getRandomValues(new Uint32Array(2)).join('-'));
                }}
                  className={`${MUSIC_TOUCH_TARGET_CLASS} music-select-target border-transparent! bg-transparent! text-text-bright`}
                >
                  {MUSIC_SORTS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </Select>
              </div>
            </div>
            <div ref={setGridWindow} className="music-library-page">
              <div className={`${MUSIC_GRID_CLASS} music-grid-probe invisible h-0 content-start overflow-clip`} aria-hidden="true">
                <div><div className="music-cover aspect-square" data-album={section === 'albums'} /><div className="h-[2.625rem]" /></div>
              </div>
              {library.loading && !libraryData ? (
                <div className={MUSIC_GRID_CLASS} style={gridStyle} aria-hidden="true">
                  {Array.from({ length: pageSize }, (_, index) => <div key={index}><div className="music-cover mx-auto aspect-square animate-pulse rounded-xl bg-surface-light" data-album={section === 'albums'} /><div className="h-[2.625rem]" /></div>)}
                </div>
              ) : library.error && !libraryData ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-negative">
                  <p>{view.favoritesError || musicErrorMessage(library.error)}</p>
                  <button type="button" onClick={library.refetch}
                    className={`rounded-control bg-surface-light px-4 text-text-bright ${MUSIC_TOUCH_TARGET_CLASS}`}
                  >Try again</button>
                </div>
              ) : items.length ? (
                <div className={MUSIC_GRID_CLASS} style={gridStyle}>
                  {items.map((item) => <MediaCard key={item.uri} item={item} albumLayout={section === 'albums'} disabled={controlsDisabled} starting={busyKey === item.uri} onPlay={playItem} />)}
                </div>
              ) : (
                <p className="rounded-xl bg-canvas/30 p-4 text-sm text-text-dim">{!online && !libraryData ? 'This listing is not available offline.' : searching ? 'No matches in this section.' : section === 'favorites' ? 'Star something in Music Assistant to see it here.' : `No ${section} in Music Assistant yet.`}</p>
              )}
            </div>
              <footer className="music-library-footer flex items-center justify-end gap-x-3 sm:gap-x-7">
                {showing && <p className="text-sm text-text-dim sm:text-base">{showing}</p>}
                {canPage && (
                  <div className="flex items-center gap-2">
                    <PagerArrow direction="previous" disabled={page === 0 || !online || library.loading} onTurn={() => setPage(page - 1)} />
                    <PagerArrow direction="next" disabled={!hasNext || !online || library.loading} onTurn={() => setPage(page + 1)} />
                  </div>
                )}
              </footer>
          </section>
        </>
      )}

      <section aria-label="Now playing" className="music-player" data-progress={Boolean(nowPlaying?.duration)}>
        <div className="music-track flex min-w-0 items-center gap-3 sm:gap-[1.35rem]">
          {nowPlaying?.artwork ? (
            <span className="size-12 shrink-0 sm:size-[3.75rem]"><ItemArtwork src={nowPlaying.artwork} eager /></span>
          ) : (
            <span aria-hidden="true" className="grid size-12 shrink-0 place-items-center rounded-xl bg-surface text-text-dim sm:size-[3.75rem]"><MusicNoteIcon className="size-7" /></span>
          )}
          <div className="min-w-0">
            <p className="truncate text-lg leading-tight font-semibold text-text-bright">{nowPlayingLines.title}</p>
            <p className="truncate text-base text-text-dim">{nowPlayingLines.subtitle}</p>
          </div>
        </div>
        <div className="music-transport flex items-center justify-center gap-2 sm:gap-3.5">
          {(['previous', playAction, 'stop', 'next'] as const).map((action) => (
            <button key={action === 'pause' ? 'play' : action} type="button" aria-label={action[0].toUpperCase() + action.slice(1)}
              disabled={controlsDisabled || (action === 'stop' && nowPlaying?.state !== 'playing' && nowPlaying?.state !== 'paused')}
              onClick={() => void runCommand(action satisfies MusicPlaybackAction, MUSIC_CONTROL_PATH, musicActionBody(selectedPlayer, action))}
              className={`grid ${MUSIC_TOUCH_TARGET_CLASS} music-transport-button place-items-center rounded-[0.9rem] text-text-bright transition-colors disabled:opacity-40 ${action === playAction ? 'music-play-button' : 'hover:bg-surface-light'}`}
            >
              <svg className="size-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={TRANSPORT[action]} /></svg>
            </button>
          ))}
        </div>
        {nowPlaying && nowPlaying.duration > 0 && (
          <div className="music-progress flex min-w-0 items-center gap-4">
            <span className="shrink-0 text-right text-base tabular-nums text-text-dim">{musicTimeLabel(elapsed)}</span>
            <input type="range" min={0} max={nowPlaying.duration} step={1} value={elapsed}
              aria-label="Playback position" aria-valuetext={`${musicTimeLabel(elapsed)} of ${musicTimeLabel(nowPlaying.duration)}`}
              title={nowPlaying.state === 'paused' ? 'Resume playback to change position' : undefined}
              disabled={controlsDisabled || !seekable}
              style={{ '--range-progress': `${progress}%` } as CSSProperties}
              {...seek.handlers}
              className={`${MUSIC_TOUCH_TARGET_CLASS} w-0 flex-1 horizon-range`}
            />
            <span className="shrink-0 text-base tabular-nums text-text-dim">{musicTimeLabel(nowPlaying.duration)}</span>
          </div>
        )}
        <div className="music-volume flex min-w-0 items-center gap-2.5">
          <svg className="size-6 shrink-0 text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9h4l4-4v14l-4-4H3zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg>
          <input id="music-volume" type="range" min={MUSIC_VOLUME_MIN} max={MUSIC_VOLUME_MAX} step={1} value={volumeValue}
            style={{ '--range-progress': `${volumeValue}%` } as CSSProperties}
            disabled={controlsDisabled}
            aria-label={`Volume for ${speakerName}`}
            aria-valuetext={musicVolumeReadout(view, volume.draft)}
            {...volume.handlers}
            className={`${MUSIC_TOUCH_TARGET_CLASS} w-0 flex-1 horizon-range`}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums text-text-dim sm:text-base">{musicVolumeReadout(view, volume.draft)}</span>
        </div>
      </section>
    </div>
  );
}
