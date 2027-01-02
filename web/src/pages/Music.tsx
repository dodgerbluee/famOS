import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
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
  MUSIC_SPEAKERS_PATH,
  MUSIC_STATUS_POLL_MS,
  MUSIC_TOUCH_TARGET_CLASS,
  MUSIC_VOLUME_MAX,
  MUSIC_VOLUME_MIN,
  musicActionBody,
  musicAlbumListingKey,
  musicCountLabel,
  musicPlaylistListingKey,
  musicControlsDisabled,
  musicErrorPanel,
  musicGridFit,
  musicHasNextPage,
  musicLibraryPath,
  musicNowPlayingLines,
  musicNowPlayingPath,
  musicPlayBody,
  musicProgressPercent,
  musicSectionCount,
  musicShowingRange,
  musicTimeLabel,
  musicView,
  musicVolumeBody,
  musicVolumeReadout,
  selectMusicPlayerId,
  type MusicCommandResponse,
  type MusicLibraryItem,
  type MusicLibraryResponse,
  type MusicNowPlaying,
  type MusicPlaybackAction,
  type MusicSectionId,
  type MusicSort,
} from '../api/music';
import { readStoredLibrary, readStoredPlayer, writeStoredPlayer, writeStoredLibrary, readStoredMusicConnection, writeStoredMusicConnection, clearStoredListings } from '../api/musicStorage';
import { musicErrorMessage, musicIsNotConfigured } from '../api/musicErrors';
import { ItemArtwork, MediaCard, MusicNoteIcon, PagerArrow, SectionIcon } from '../components/music/MusicParts';
import { useMusicSlider } from '../hooks/useMusicSlider';
import { AlbumManager } from '../components/music/AlbumManager';
import { PlaylistChooser } from '../components/music/PlaylistChooser';
import { Select } from '../components/ui/Select';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { discardQueries, invalidateQuery, useQuery } from '../lib/query';

/**
 * Covers are square and as many fit in a row as the room beside the player
 * allows, so the grid is sized by the artwork. Both
 * the listing and the loading skeleton use it, which is what keeps the page
 * from changing width under the reader while the first page arrives.
 */
const MUSIC_GRID_CLASS = 'music-page-grid grid';

const TRANSPORT = {
  previous: 'M5 5h2v14H5zm13 0L7 12l11 7z',
  play: 'M8 5v14l11-7z',
  pause: 'M7 5h4v14H7zm6 0h4v14h-4z',
  stop: 'M5 5h14v14H5z',
  next: 'M17 5h2v14h-2zM6 5l11 7-11 7z',
};

export function Music() {
  const { user, hasPermission } = useAuth();
  const canSetUp = hasPermission('settings.edit');
  const familyId = user?.familyId ?? '';
  const canControl = hasPermission('music.control');
  const canManageAlbums = canSetUp;
  const [choosingPlaylists, setChoosingPlaylists] = useState(false);
  const [managingAlbums, setManagingAlbums] = useState(false);
  const [listingsEdited, setListingsEdited] = useState(false);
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
  const speakers = useQuery<MusicLibraryResponse>(MUSIC_SPEAKERS_PATH, () => api.get(MUSIC_SPEAKERS_PATH), {
    enabled: online && visible,
    staleTime: MUSIC_LIBRARY_CACHE_MS,
    refetchInterval: MUSIC_LIBRARY_CACHE_MS,
  });
  const connection = speakers.data?.albumServerId || (!online ? readStoredMusicConnection(familyId) : '');
  const storedLibrary = useMemo(() => persistLibrary && !(listingsEdited && section !== 'artists') ? readStoredLibrary(libraryKey, familyId, connection) : null, [libraryKey, persistLibrary, listingsEdited, section, familyId, connection]);
  const storedSpeakers = useMemo(() => readStoredLibrary(MUSIC_SPEAKERS_PATH, familyId, connection), [familyId, connection]);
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
      writeStoredLibrary(MUSIC_SPEAKERS_PATH, speakers.data, familyId, speakers.data.albumServerId);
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
  if (refreshAlbums && page > 0 && library.data && items.length === 0) setPage(0);
  const hasNext = pageSize > 0 && (favorites
    ? offset + pageSize < view.favorites.length
    : offset + pageSize <= 10_000 && musicHasNextPage(section, view, items.length, page, pageSize, searching));
  const canPage = page > 0 || hasNext;
  const showing = musicShowingRange(section, view, items, searching, page, pageSize);
  const progress = musicProgressPercent(elapsed, nowPlaying?.duration ?? 0);
  const playAction = view.playing ? 'pause' : 'play';
  const choosePlayer = (playerId: string) => {
    setPreferredPlayer(playerId);
    writeStoredPlayer(playerId);
  };
  // A list beside the library where there is room, and one field where there is not.
  const speakerPicker = view.players.length > 0 && (
    <div className="music-speakers">
      <p className="text-sm text-ink-muted">Play on</p>
      <Select aria-label="Speaker"
        className={`${MUSIC_TOUCH_TARGET_CLASS} music-speaker-select music-select-target`}
        value={selectedPlayer}
        disabled={view.offline || busyKey !== ''}
        onValueChange={choosePlayer}
      >
        {view.players.map((player) => <option key={player.id} value={player.id}>{player.name}{player.available ? '' : ' · offline'}</option>)}
      </Select>
      <ul className="music-speaker-list" aria-label="Speakers">
        {view.players.map((player) => (
          <li key={player.id}>
            <button type="button" aria-pressed={player.id === selectedPlayer} disabled={view.offline || busyKey !== ''} onClick={() => choosePlayer(player.id)}>
              <svg className="size-6 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="5" y="2" width="14" height="20" rx="3"/><circle cx="12" cy="14" r="3"/><path d="M12 6h.01" strokeLinecap="round"/></svg>
              <span className="min-w-0 flex-1 truncate">{player.name}</span>
              {!player.available ? <small>Offline</small> : player.id === selectedPlayer && view.playing ? <small>Playing</small> : null}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <div className="music-page">
      {managingAlbums && canManageAlbums && <AlbumManager online={online} initialSearch={searchQuery} onClose={() => setManagingAlbums(false)} onChange={() => {
        clearStoredListings(familyId, library.data?.albumServerId ?? connection, musicAlbumListingKey);
        setListingsEdited(true);
        setPage(0);
        discardQueries(musicAlbumListingKey);
      }} />}
      {choosingPlaylists && <PlaylistChooser onClose={() => setChoosingPlaylists(false)} onChange={() => {
        clearStoredListings(familyId, library.data?.albumServerId ?? connection, musicPlaylistListingKey);
        setListingsEdited(true);
        setPage(0);
        discardQueries(musicPlaylistListingKey);
      }} />}
      <header className="music-heading flex shrink-0 items-center gap-2 sm:gap-3">
        <h1 className="text-2xl font-bold">Music</h1>
        {view.offline && <span role="status" className="text-sm text-ink-muted">Offline — controls are paused</span>}
      </header>

      <div className="music-browse">
      {errorPanel ? (
        <section role="alert" className="music-library flex flex-col items-start gap-3 p-6">
          <h2 className="text-lg font-semibold text-ink">{errorPanel === 'not-configured' ? 'Music is not set up for this household' : 'Music is unavailable right now'}</h2>
          <p className="text-sm text-ink-muted">{musicErrorMessage(library.error)}</p>
          <button type="button" onClick={() => { library.refetch(); speakers.refetch(); }}
            className={`rounded-control bg-panel-raised px-4 text-sm ${MUSIC_TOUCH_TARGET_CLASS}`}
          >Try again</button>
          {errorPanel === 'not-configured' && canSetUp && <Link to="/integrations/music" className="text-sm font-semibold text-brand-soft underline">Set up music in Settings › Integrations</Link>}
        </section>
      ) : (
        <>
          <div className="music-toolbar">
            <form role="search" className="relative min-w-0" onSubmit={(event) => { event.preventDefault(); applySearch(searchDraft.trim()); }}>
              <label className="sr-only" htmlFor="music-search">Search playlists, albums, and artists</label>
              <svg className="pointer-events-none absolute left-6 top-1/2 size-6 -translate-y-1/2 text-ink" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m16.5 16.5 4 4"/></svg>
              <input id="music-search" type="search" placeholder="Search playlists, albums, and artists" value={searchDraft} maxLength={MUSIC_SEARCH_MAX_CHARS} disabled={view.offline} onChange={(event) => setSearchDraft(event.target.value)}
                className={`${MUSIC_TOUCH_TARGET_CLASS} music-search w-full rounded-full pl-14 pr-3 text-base text-ink placeholder:text-ink-muted sm:pl-[4.15rem] sm:text-lg`}
              />
            </form>
            <div role="group" aria-label="Library sections" className="music-tabs grid grid-cols-4">
              {MUSIC_SECTIONS.map((entry) => (
                <button key={entry.id} type="button" aria-pressed={section === entry.id} onClick={() => { if (section !== entry.id) { setSection(entry.id); setPage(0); } }}
                  className={`music-tab flex ${MUSIC_TOUCH_TARGET_CLASS} items-center justify-center gap-1.5 rounded-full px-3 text-xs font-semibold transition-colors sm:gap-2 sm:text-base`}
                >
                  <SectionIcon section={entry.id} />{entry.label}
                </button>
              ))}
            </div>
          </div>

          {warning && <p role="alert" className="music-notice text-sm text-negative">{warning}</p>}
          {refreshAlbums && libraryData?.albumsTruncated && <p role="status" className="music-notice text-sm text-ink-muted">This album list is limited. Search to find more albums.</p>}
          {!canControl && <p className="music-notice text-sm text-ink-muted">This screen can browse the library, but only an adult can start playback or change the volume.</p>}

          <section aria-labelledby="music-section-heading" className="music-library" aria-busy={library.loading}>
            <div className="music-library-heading flex flex-wrap items-center justify-between gap-x-3">
              <div className="flex min-w-0 items-baseline gap-3 sm:gap-5">
                <h2 id="music-section-heading" className="text-xl leading-tight font-bold text-ink sm:text-[1.625rem]">{activeSection.label}</h2>
                {libraryData && <span className="text-sm text-ink-muted sm:text-base">{musicCountLabel(musicSectionCount(section, view, favorites ? view.favorites.length : items.length, searching))}</span>}
              </div>
              <div className="flex items-center gap-1 text-sm sm:text-base">
                {(section === 'albums' || section === 'playlists') && canSetUp && <button type="button" disabled={!online} onClick={() => (section === 'albums' ? setManagingAlbums(true) : setChoosingPlaylists(true))}
                  className={`${MUSIC_TOUCH_TARGET_CLASS} shrink-0 rounded-control px-2 text-xs font-medium text-ink hover:bg-panel-raised disabled:opacity-50 sm:px-3 sm:text-sm`}
                >
                  {section === 'albums' ? 'Manage albums' : 'Choose playlists'}
                </button>}
                <span className="text-ink-muted">Sort:</span>
                <Select aria-label="Sort the listing" value={sort} disabled={view.offline} onValueChange={(value) => {
                  setSort(value as MusicSort); setPage(0);
                  if (value === 'random') setShuffleSeed(crypto.getRandomValues(new Uint32Array(2)).join('-'));
                }}
                  className={`${MUSIC_TOUCH_TARGET_CLASS} music-select-target border-transparent! bg-transparent! text-ink`}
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
                  {Array.from({ length: pageSize }, (_, index) => <div key={index}><div className="music-cover mx-auto aspect-square animate-pulse rounded-xl bg-panel-raised" data-album={section === 'albums'} /><div className="h-[2.625rem]" /></div>)}
                </div>
              ) : library.error && !libraryData ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-negative">
                  <p>{view.favoritesError || musicErrorMessage(library.error)}</p>
                  <button type="button" onClick={library.refetch}
                    className={`rounded-control bg-panel-raised px-4 text-ink ${MUSIC_TOUCH_TARGET_CLASS}`}
                  >Try again</button>
                </div>
              ) : items.length ? (
                <div className={MUSIC_GRID_CLASS} style={gridStyle}>
                  {items.map((item) => <MediaCard key={item.uri} item={item} albumLayout={section === 'albums'} disabled={controlsDisabled} starting={busyKey === item.uri} onPlay={playItem} />)}
                </div>
              ) : (
                <p className="rounded-xl bg-canvas/30 p-4 text-sm text-ink-muted">{!online && !libraryData ? 'This listing is not available offline.' : searching ? 'No matches in this section.' : section === 'favorites' ? 'Star something in Music Assistant to see it here.' : `No ${section} in Music Assistant yet.`}</p>
              )}
            </div>
              <footer className="music-library-footer flex items-center justify-end gap-x-3 sm:gap-x-7">
                {showing && <p className="text-sm text-ink-muted sm:text-base">{showing}</p>}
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
      </div>

      <section aria-label="Now playing" className="music-player" data-progress={Boolean(nowPlaying?.duration)}>
        <div className="music-track flex min-w-0 items-center gap-3 sm:gap-[1.35rem]">
          {nowPlaying?.artwork ? (
            <span className="music-track-cover"><ItemArtwork src={nowPlaying.artwork} eager /></span>
          ) : (
            <span aria-hidden="true" className="music-track-cover grid place-items-center rounded-xl bg-panel-raised text-ink-muted"><MusicNoteIcon className="size-7" /></span>
          )}
          <div className="min-w-0">
            <p className="line-clamp-2 text-xl leading-tight font-semibold text-ink">{nowPlayingLines.title}</p>
            <p className="truncate text-base text-ink-muted">{nowPlayingLines.subtitle}</p>
          </div>
        </div>
        <div className="music-transport flex items-center justify-center gap-2 sm:gap-3.5">
          {(['previous', playAction, 'stop', 'next'] as const).map((action) => (
            <button key={action === 'pause' ? 'play' : action} type="button" aria-label={action[0].toUpperCase() + action.slice(1)}
              disabled={controlsDisabled || (action === 'stop' && nowPlaying?.state !== 'playing' && nowPlaying?.state !== 'paused')}
              onClick={() => void runCommand(action satisfies MusicPlaybackAction, MUSIC_CONTROL_PATH, musicActionBody(selectedPlayer, action))}
              className={`grid ${MUSIC_TOUCH_TARGET_CLASS} music-transport-button place-items-center rounded-full text-ink transition-colors disabled:opacity-40 ${action === playAction ? 'music-play-button' : 'hover:bg-panel-hover'}`}
            >
              <svg className="size-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={TRANSPORT[action]} /></svg>
            </button>
          ))}
        </div>
        {nowPlaying && nowPlaying.duration > 0 && (
          <div className="music-progress flex min-w-0 items-center gap-4">
            <span className="shrink-0 text-right text-base tabular-nums text-ink-muted">{musicTimeLabel(elapsed)}</span>
            <input type="range" min={0} max={nowPlaying.duration} step={1} value={elapsed}
              aria-label="Playback position" aria-valuetext={`${musicTimeLabel(elapsed)} of ${musicTimeLabel(nowPlaying.duration)}`}
              title={nowPlaying.state === 'paused' ? 'Resume playback to change position' : undefined}
              disabled={controlsDisabled || !seekable}
              style={{ '--range-progress': `${progress}%` } as CSSProperties}
              {...seek.handlers}
              className={`${MUSIC_TOUCH_TARGET_CLASS} w-0 flex-1 horizon-range`}
            />
            <span className="shrink-0 text-base tabular-nums text-ink-muted">{musicTimeLabel(nowPlaying.duration)}</span>
          </div>
        )}
        <div className="music-volume flex min-w-0 items-center gap-2.5">
          <svg className="size-6 shrink-0 text-ink" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9h4l4-4v14l-4-4H3zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg>
          <input id="music-volume" type="range" min={MUSIC_VOLUME_MIN} max={MUSIC_VOLUME_MAX} step={1} value={volumeValue}
            style={{ '--range-progress': `${volumeValue}%` } as CSSProperties}
            disabled={controlsDisabled}
            aria-label={`Volume for ${speakerName}`}
            aria-valuetext={musicVolumeReadout(view, volume.draft)}
            {...volume.handlers}
            className={`${MUSIC_TOUCH_TARGET_CLASS} w-0 flex-1 horizon-range`}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums text-ink-muted sm:text-base">{musicVolumeReadout(view, volume.draft)}</span>
        </div>
        {speakerPicker}
      </section>
    </div>
  );
}
