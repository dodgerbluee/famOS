import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import {
  MUSIC_CONTROL_PATH,
  MUSIC_FAVORITES_LIMIT,
  MUSIC_LIBRARY_CACHE_MS,
  MUSIC_PAGE_SIZE,
  MUSIC_PLAY_PATH,
  MUSIC_SEARCH_DEBOUNCE_MS,
  MUSIC_SEARCH_MAX_CHARS,
  MUSIC_STATUS_POLL_MS,
  MUSIC_TOUCH_TARGET_CLASS,
  MUSIC_VOLUME_COMMIT_MS,
  MUSIC_VOLUME_MAX,
  MUSIC_VOLUME_MIN,
  musicActionBody,
  musicControlsDisabled,
  musicErrorMessage,
  musicErrorPanel,
  musicHasMorePages,
  musicIsNotConfigured,
  musicLibraryPath,
  musicMergeLibraryPages,
  musicNowPlayingLabel,
  musicNowPlayingPath,
  musicPlayBody,
  musicView,
  musicVolumeBody,
  musicVolumeReadout,
  musicVolumeSliderValue,
  readStoredLibrary,
  selectMusicPlayerId,
  writeStoredLibrary,
  type MusicCommandResponse,
  type MusicLibraryItem,
  type MusicLibraryResponse,
  type MusicNowPlaying,
  type MusicPlaybackAction,
} from '../api/music';
import { Select } from '../components/ui/Select';
import { useAuth } from '../contexts/AuthContext';
import { invalidateQuery, useQuery } from '../lib/query';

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

/** Stable empty list for the derived 'Load more' pages, so the memos below do not churn. */
const EMPTY_PAGES: MusicLibraryResponse[] = [];

function ItemArtwork({ src }: { src: string }) {
  if (!src) {
    return (
      <div aria-hidden="true" className="grid aspect-square w-full place-items-center bg-surface text-text-dim">
        <svg className="h-8 w-8" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      </div>
    );
  }
  return <img src={src} alt="" loading="lazy" className="aspect-square w-full object-cover" />;
}

function MediaCard({
  item,
  disabled,
  starting,
  onPlay,
}: {
  item: MusicLibraryItem;
  disabled: boolean;
  starting: boolean;
  onPlay: (item: MusicLibraryItem) => void;
}) {
  return (
    <article className="overflow-hidden rounded-card bg-surface-light">
      <div className="relative">
        <ItemArtwork src={item.artwork} />
        <button
          type="button"
          aria-label={`Play ${item.name}`}
          disabled={disabled || starting}
          onClick={() => onPlay(item)}
          className={`absolute bottom-2 right-2 grid ${MUSIC_TOUCH_TARGET_CLASS} place-items-center rounded-full bg-surface/90 text-text-bright shadow-lg backdrop-blur transition-colors hover:bg-primary/30 disabled:opacity-40`}
        >
          {starting ? (
            <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true">
              <path d="M21 12a9 9 0 1 1-6.2-8.6" />
            </svg>
          ) : (
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </button>
      </div>
      <div className="min-w-0 p-3">
        <h3 className="truncate text-sm font-semibold text-text-bright">{item.name}</h3>
        <p className="truncate text-xs text-text-dim">{starting ? 'Starting…' : item.favorite ? 'Family favorite' : 'From the library'}</p>
      </div>
    </article>
  );
}

function MediaSection({
  id,
  title,
  items,
  emptyLabel,
  disabled,
  busyKey,
  onPlay,
}: {
  id: string;
  title: string;
  items: MusicLibraryItem[];
  emptyLabel: string;
  disabled: boolean;
  busyKey: string;
  onPlay: (item: MusicLibraryItem) => void;
}) {
  return (
    <section aria-labelledby={id}>
      {/* The tab button above the grid already names the section in print;
          the heading stays for screen readers only, so the covers get the
          vertical space instead. */}
      <h2 id={id} className="sr-only">
        {title}
      </h2>
      {items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-sm text-text-dim">{emptyLabel}</p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((item) => (
            <MediaCard key={item.uri} item={item} disabled={disabled} starting={busyKey === item.uri} onPlay={onPlay} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * The three library views, switched with a segmented tab button rather than
 * stacked one under another: the page itself never scrolls, so each view
 * gets the whole content area and scrolls inside it.
 */
const MUSIC_SECTIONS = [
  { id: 'favorites', label: 'Favorites' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'artists', label: 'Artists' },
] as const;

type MusicSectionId = (typeof MUSIC_SECTIONS)[number]['id'];

/**
 * Music: the household's Music Assistant library, plus a now-playing bar that
 * stays on screen while a family member browses.
 *
 * The FamOS server owns the Music Assistant address, its credentials and the
 * approved speakers, so this page only names an item and a speaker taken from
 * the lists the server hands back. Library data is reused briefly between
 * visits (MUSIC_LIBRARY_CACHE_MS) and survives a reload while offline from
 * local storage, because the collection changes rarely, while playback state
 * is polled (MUSIC_STATUS_POLL_MS) so the bar follows the speaker rather than
 * what was last tapped. Family favorites come from the server's own
 * `favorites=true` listing, so a starred item outside the first browse page
 * still appears near the top, and 'Load more' walks the rest of a large
 * library with the server's paging contract. Every control is disabled while
 * the browser is offline, while a command is in flight, or when the server has
 * no usable speaker for this session, and each failure is explained in words a
 * family member can act on.
 */
export function Music() {
  // music.control is what lets this session write to the speakers. A kid
  // session browses read-only by default, and the view folds the permission
  // into controlsEnabled so every control greys out together.
  const { hasPermission } = useAuth();
  const canControl = hasPermission('music.control');
  const [preferredPlayer, setPreferredPlayer] = useState(readStoredPlayer);
  const [section, setSection] = useState<MusicSectionId>('favorites');
  const [searchDraft, setSearchDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState('');
  const [commandError, setCommandError] = useState('');
  // 'Load more' pages and their error belong to the search term that fetched
  // them, so a new term starts the listing over without an effect, and a
  // response that arrives after the term changed is kept under its own term
  // instead of being appended to the wrong listing.
  const [more, setMore] = useState<{ query: string; pages: MusicLibraryResponse[]; error: string }>({
    query: '',
    pages: [],
    error: '',
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const searchTimer = useRef<number | null>(null);
  const volumeTimer = useRef<number | null>(null);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);

  useEffect(() => {
    if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    searchTimer.current = window.setTimeout(() => setSearchQuery(searchDraft.trim()), MUSIC_SEARCH_DEBOUNCE_MS);
    return () => {
      if (searchTimer.current !== null) window.clearTimeout(searchTimer.current);
    };
  }, [searchDraft]);

  // A pending volume commit must not outlive the page.
  useEffect(() => {
    return () => {
      if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
    };
  }, []);

  // One cache key per search term, so returning to the browse view - or to a
  // term that was already typed - reuses the library instead of re-requesting
  // it on every tap.
  const libraryKey = musicLibraryPath(searchQuery ? { search: searchQuery, limit: MUSIC_PAGE_SIZE } : { limit: MUSIC_PAGE_SIZE });
  const favoritesKey = musicLibraryPath(
    searchQuery
      ? { search: searchQuery, favorites: true, limit: MUSIC_FAVORITES_LIMIT }
      : { favorites: true, limit: MUSIC_FAVORITES_LIMIT },
  );

  // A reload while offline paints the last library this exact request returned
  // before the network is even tried; the fetch still runs and takes over when
  // it answers. The saved copy is read once per request key and combined where
  // it is used, rather than pushed into the query cache during render: seeding
  // it there mutated an external store on the render path, which is the pattern
  // the repo's lint already flags in src/lib/query.ts, and nothing tested it.
  const storedLibrary = useMemo(() => readStoredLibrary(libraryKey), [libraryKey]);

  const library = useQuery<MusicLibraryResponse>(libraryKey, () => api.get<MusicLibraryResponse>(libraryKey), {
    staleTime: MUSIC_LIBRARY_CACHE_MS,
  });
  const favorites = useQuery<MusicLibraryResponse>(favoritesKey, () => api.get<MusicLibraryResponse>(favoritesKey), {
    staleTime: MUSIC_LIBRARY_CACHE_MS,
  });

  // A response that has arrived always wins; the saved copy is only what paints
  // until one does.
  const libraryData = library.data ?? storedLibrary;
  useEffect(() => {
    // Only a response that actually came off the network is worth saving.
    // Re-saving the saved copy would re-stamp its age on every offline reload,
    // and a library nobody has refreshed in a month would never expire.
    if (library.data) writeStoredLibrary(libraryKey, library.data);
  }, [libraryKey, library.data]);

  // A new search starts the listing over from the first page: pages and
  // errors fetched for another term are simply not shown, so no effect has
  // to reset state when the term changes.
  const extraPages = more.query === searchQuery ? more.pages : EMPTY_PAGES;
  const moreError = more.query === searchQuery ? more.error : '';

  const selectedPlayer = selectMusicPlayerId(libraryData?.players ?? [], preferredPlayer);
  const statusKey = selectedPlayer ? musicNowPlayingPath(selectedPlayer) : null;
  const status = useQuery<MusicNowPlaying>(
    statusKey,
    () => api.get<MusicNowPlaying>(statusKey ?? musicNowPlayingPath(selectedPlayer)),
    { staleTime: MUSIC_STATUS_POLL_MS, refetchInterval: MUSIC_STATUS_POLL_MS },
  );

  const view = useMemo(
    () =>
      musicView({
        online,
        configured: !musicIsNotConfigured(library.error),
        library: libraryData,
        favorites: favorites.data ?? null,
        favoritesError: favorites.error,
        nowPlaying: status.data ?? null,
        preferredPlayer,
        canControl,
      }),
    [online, library.error, libraryData, favorites.data, favorites.error, status.data, preferredPlayer, canControl],
  );

  const controlsDisabled = musicControlsDisabled(view, busyKey);

  const choosePlayer = useCallback((playerId: string) => {
    setPreferredPlayer(playerId);
    writeStoredPlayer(playerId);
  }, []);

  const runCommand = useCallback(
    async (key: string, path: string, body: unknown) => {
      setBusyKey(key);
      setCommandError('');
      try {
        await api.post<MusicCommandResponse>(path, body);
        if (statusKey) invalidateQuery(statusKey);
      } catch (err) {
        setCommandError(musicErrorMessage(err));
      } finally {
        setBusyKey('');
      }
    },
    [statusKey],
  );

  const playItem = useCallback(
    (item: MusicLibraryItem) => runCommand(item.uri, MUSIC_PLAY_PATH, musicPlayBody(view.selectedPlayer, item.uri)),
    [runCommand, view.selectedPlayer],
  );

  const sendAction = useCallback(
    (action: MusicPlaybackAction) => runCommand(action, MUSIC_CONTROL_PATH, musicActionBody(view.selectedPlayer, action)),
    [runCommand, view.selectedPlayer],
  );

  // Dragging the slider would otherwise post a command per pixel and a keyboard
  // arrow per keypress; the value is held locally and sent once - when the
  // finger lifts, when the slider loses focus, or once the keys go quiet.
  const commitVolume = useCallback(
    (value: number | null) => {
      if (volumeTimer.current !== null) {
        window.clearTimeout(volumeTimer.current);
        volumeTimer.current = null;
      }
      if (value === null) return;
      setVolumeDraft(null);
      void runCommand('volume', MUSIC_CONTROL_PATH, musicVolumeBody(view.selectedPlayer, value));
    },
    [runCommand, view.selectedPlayer],
  );

  const nudgeVolume = useCallback(
    (value: number) => {
      setVolumeDraft(value);
      if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
      volumeTimer.current = window.setTimeout(() => commitVolume(value), MUSIC_VOLUME_COMMIT_MS);
    },
    [commitVolume],
  );

  const loadMore = useCallback(async () => {
    if (!online || loadingMore) return;
    setLoadingMore(true);
    setMore((state) => (state.query === searchQuery ? { ...state, error: '' } : { query: searchQuery, pages: [], error: '' }));
    try {
      const page = await api.get<MusicLibraryResponse>(
        musicLibraryPath({
          ...(searchQuery ? { search: searchQuery } : {}),
          limit: MUSIC_PAGE_SIZE,
          // One offset walks both kinds, because the server answers playlists
          // and artists with the same paging parameters: the page after the
          // last one this screen fetched is the next page for both of them.
          offset: MUSIC_PAGE_SIZE * (extraPages.length + 1),
        }),
      );
      setMore((state) =>
        state.query === searchQuery ? { ...state, pages: [...state.pages, page] } : { query: searchQuery, pages: [page], error: '' },
      );
    } catch (err) {
      const message = musicErrorMessage(err);
      setMore((state) => (state.query === searchQuery ? { ...state, error: message } : { query: searchQuery, pages: [], error: message }));
    } finally {
      setLoadingMore(false);
    }
  }, [online, loadingMore, searchQuery, extraPages.length]);

  const merged = useMemo(() => musicMergeLibraryPages([libraryData, ...extraPages]), [libraryData, extraPages]);
  // Only the newest page decides whether another one is worth asking for, so a
  // collection that has run out stops offering 'Load more' instead of offering
  // it forever because an older page happened to be full.
  const hasMore = musicHasMorePages([libraryData, ...extraPages], MUSIC_PAGE_SIZE);

  const errorPanel = musicErrorPanel(library.error, libraryData);
  // The speaker's own name is shown as Music Assistant knows it; it already
  // says which room the speaker lives in.
  const speakerName = view.selectedPlayerName || 'your speaker';
  const nowPlaying = view.nowPlaying;
  const nowPlayingLabel = musicNowPlayingLabel(view);
  const volumeValue = musicVolumeSliderValue(view, volumeDraft);

  return (
    <div className="flex min-h-full flex-col gap-4 p-[var(--page-gutter)] md:h-full md:min-h-0">
      <div className="horizon-page-header flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text-bright">Music</h1>
          <p className="text-sm text-text-dim">
            {view.players.length === 0 ? 'No speaker has been approved for music yet' : `Playing on ${speakerName}`}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              view.offline ? 'bg-negative/20 text-negative' : 'bg-surface-light text-text-dim'
            }`}
          >
            {view.offline ? 'Offline — controls are paused' : 'Online'}
          </span>
          <Select
            aria-label="Speaker"
            className={MUSIC_TOUCH_TARGET_CLASS}
            value={view.selectedPlayer}
            disabled={view.offline || busyKey !== '' || view.players.length === 0}
            onValueChange={choosePlayer}
          >
            {view.players.map((player) => (
              <option key={player.id} value={player.id}>
                {player.name}
                {player.available ? '' : ' · offline'}
              </option>
            ))}
          </Select>
        </div>
      </div>

      {errorPanel ? (
        <section role="alert" aria-live="polite" className="rounded-card bg-surface p-6">
          <h2 className="text-lg font-semibold text-text-bright">
            {errorPanel === 'not-configured' ? 'Music is not set up for this household' : 'Music is unavailable right now'}
          </h2>
          <p className="mt-2 text-sm text-text-dim">{musicErrorMessage(library.error)}</p>
          <button
            type="button"
            onClick={library.refetch}
            className={`mt-4 inline-flex ${MUSIC_TOUCH_TARGET_CLASS} items-center rounded-control bg-surface-light px-4 text-sm font-medium text-text-bright transition-colors hover:bg-primary/20`}
          >
            Try again
          </button>
        </section>
      ) : (
        <>
          <form
            role="search"
            className="shrink-0"
            onSubmit={(event) => {
              event.preventDefault();
              setSearchQuery(searchDraft.trim());
            }}
          >
            <label className="sr-only" htmlFor="music-search">
              Search playlists and artists
            </label>
            <input
              id="music-search"
              type="search"
              placeholder="Search playlists and artists"
              value={searchDraft}
              maxLength={MUSIC_SEARCH_MAX_CHARS}
              disabled={view.offline}
              onChange={(event) => setSearchDraft(event.target.value)}
              className={`${MUSIC_TOUCH_TARGET_CLASS} w-full max-w-md rounded-control bg-surface-light px-4 text-sm text-text-bright placeholder:text-text-dim disabled:opacity-40`}
            />
          </form>

          {library.error && !errorPanel && (
            <p role="alert" className="text-sm text-negative">
              {musicErrorMessage(library.error)}
            </p>
          )}
          {status.error && !status.data && (
            <p role="alert" className="text-sm text-negative">
              {musicErrorMessage(status.error)}
            </p>
          )}
          {commandError && (
            <p role="alert" aria-live="assertive" className="text-sm text-negative">
              {commandError}
            </p>
          )}
          {!canControl && (
            <p className="text-sm text-text-dim">
              This screen can browse the library, but only an adult can start playback or change the volume.
            </p>
          )}

          {library.loading && !libraryData ? (
            <div className="min-h-0 flex-1 space-y-3 md:overflow-y-auto" aria-busy="true">
              <div className="h-20 animate-pulse rounded-card bg-surface-light" />
              <div className="h-20 animate-pulse rounded-card bg-surface-light" />
            </div>
          ) : (
            <>
              <div
                role="group"
                aria-label="Library sections"
                className="grid shrink-0 grid-cols-3 divide-x divide-border overflow-hidden rounded-control border border-border bg-surface"
              >
                {MUSIC_SECTIONS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    aria-pressed={section === entry.id}
                    onClick={() => setSection(entry.id)}
                    className={`inline-flex ${MUSIC_TOUCH_TARGET_CLASS} items-center justify-center text-sm font-medium transition-colors ${section === entry.id ? 'bg-primary/20 text-text-bright' : 'text-text-dim hover:bg-surface-light'}`}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>

              {/* The page stops here: the active view owns the rest of the
                  height and scrolls inside it, so the now-playing bar keeps
                  its place at the bottom while covers move behind it. */}
              <div className="flex min-h-0 flex-1 flex-col md:overflow-y-auto">
                {section === 'favorites' && (
                  <>
                    {/* A favorites request that fails must not read as
                        'nothing is marked favorite yet'. The message is only
                        set when nothing is cached behind it, so a stale
                        listing stays quiet. */}
                    {view.favoritesError && (
                      <p role="alert" className="mb-3 text-sm text-negative">
                        {view.favoritesError}
                      </p>
                    )}
                    <MediaSection
                      id="music-favorites"
                      title="Family favorites"
                      items={view.favorites}
                      emptyLabel={
                        view.favoritesError
                          ? 'The favorites list could not be loaded, so this section may be empty even though favorites exist.'
                          : searchQuery
                            ? 'No favorite playlist or artist matches that search.'
                            : 'Nothing is marked favorite yet. Star a playlist in Music Assistant and it appears here.'
                      }
                      disabled={controlsDisabled}
                      busyKey={busyKey}
                      onPlay={playItem}
                    />
                  </>
                )}
                {section === 'playlists' && (
                  <MediaSection
                    id="music-playlists"
                    title="Playlists"
                    items={merged.playlists}
                    emptyLabel={searchQuery ? 'No playlist matches that search.' : 'No playlists in Music Assistant yet.'}
                    disabled={controlsDisabled}
                    busyKey={busyKey}
                    onPlay={playItem}
                  />
                )}
                {section === 'artists' && (
                  <MediaSection
                    id="music-artists"
                    title="Artists"
                    items={merged.artists}
                    emptyLabel={searchQuery ? 'No artist matches that search.' : 'No artists in Music Assistant yet.'}
                    disabled={controlsDisabled}
                    busyKey={busyKey}
                    onPlay={playItem}
                  />
                )}
                {/* 'Load more' walks the browse listing, which is what the
                    playlists and artists tabs show; the favorites tab answers
                    from its own single request. */}
                {section !== 'favorites' && hasMore && (
                  <div className="mt-4 flex flex-col items-center gap-2">
                    <button
                      type="button"
                      onClick={loadMore}
                      disabled={loadingMore || !online}
                      className={`inline-flex ${MUSIC_TOUCH_TARGET_CLASS} items-center rounded-control bg-surface-light px-5 text-sm font-medium text-text-bright transition-colors hover:bg-primary/20 disabled:opacity-40`}
                    >
                      {loadingMore ? 'Loading…' : 'Load more'}
                    </button>
                    {moreError && (
                      <p role="alert" className="text-sm text-negative">
                        {moreError}
                      </p>
                    )}
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

      <section
        aria-label="Now playing"
        className="shrink-0 flex flex-wrap items-center gap-4 rounded-t-card border-t border-border bg-surface/95 p-4 backdrop-blur"
      >
        {nowPlaying?.artwork ? (
          <img src={nowPlaying.artwork} alt="" className="h-14 w-14 shrink-0 rounded-card object-cover" />
        ) : (
          <div aria-hidden="true" className="h-14 w-14 shrink-0 rounded-card bg-surface-light" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-text-bright">{nowPlayingLabel}</p>
          <p className="truncate text-xs text-text-dim">
            {view.playing ? `Playing on ${speakerName}` : `Idle on ${speakerName}`}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous"
            disabled={controlsDisabled}
            onClick={() => sendAction('previous')}
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} w-12 place-items-center rounded-control bg-surface-light text-text-bright transition-colors hover:bg-primary/20 disabled:opacity-40`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M19 20 9 12l10-8v16Z" />
              <path d="M5 4v16" />
            </svg>
          </button>
          <button
            type="button"
            aria-label={view.playing ? 'Pause' : 'Play'}
            disabled={controlsDisabled}
            onClick={() => sendAction(view.playing ? 'pause' : 'play')}
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} w-16 place-items-center rounded-control bg-primary text-white transition-colors hover:bg-primary-light disabled:opacity-40`}
          >
            {view.playing ? (
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5h3v14H8zM13 5h3v14h-3z" />
              </svg>
            ) : (
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            aria-label="Next"
            disabled={controlsDisabled}
            onClick={() => sendAction('next')}
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} w-12 place-items-center rounded-control bg-surface-light text-text-bright transition-colors hover:bg-primary/20 disabled:opacity-40`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M5 4l10 8-10 8V4Z" />
              <path d="M19 4v16" />
            </svg>
          </button>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-text-dim" htmlFor="music-volume">
            Volume
          </label>
          <input
            id="music-volume"
            type="range"
            min={MUSIC_VOLUME_MIN}
            max={MUSIC_VOLUME_MAX}
            step={1}
            value={volumeValue}
            disabled={controlsDisabled}
            aria-label={`Volume for ${speakerName}`}
            aria-valuetext={musicVolumeReadout(view, volumeDraft)}
            onChange={(event) => nudgeVolume(Number(event.target.value))}
            onPointerUp={() => commitVolume(volumeDraft)}
            onBlur={() => commitVolume(volumeDraft)}
            className={`${MUSIC_TOUCH_TARGET_CLASS} w-32`}
          />
          <span className="w-10 text-right text-sm tabular-nums text-text-dim">{musicVolumeReadout(view, volumeDraft)}</span>
        </div>
      </section>
    </div>
  );
}
