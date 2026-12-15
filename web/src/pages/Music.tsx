import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { api } from '../api/client';
import {
  MUSIC_CONTROL_PATH,
  MUSIC_FAVORITES_LIMIT,
  MUSIC_LIBRARY_CACHE_MS,
  MUSIC_PAGE_SIZE,
  MUSIC_PLAY_PATH,
  MUSIC_SEARCH_DEBOUNCE_MS,
  MUSIC_SEARCH_MAX_CHARS,
  MUSIC_SECTIONS,
  MUSIC_SORTS,
  MUSIC_STATUS_POLL_MS,
  MUSIC_TOUCH_TARGET_CLASS,
  MUSIC_VOLUME_COMMIT_MS,
  MUSIC_VOLUME_MAX,
  MUSIC_VOLUME_MIN,
  musicActionBody,
  musicCardSubtitle,
  musicCountLabel,
  musicControlsDisabled,
  musicErrorMessage,
  musicErrorPanel,
  musicHasMorePages,
  musicIsNotConfigured,
  musicLibraryPath,
  musicMergeLibraryPages,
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
  musicVolumeSliderValue,
  readStoredLibrary,
  selectMusicPlayerId,
  writeStoredLibrary,
  type MusicCommandResponse,
  type MusicLibraryItem,
  type MusicLibraryResponse,
  type MusicNowPlaying,
  type MusicPlaybackAction,
  type MusicSectionId,
  type MusicSort,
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

/**
 * Covers are square and the mockup packs twelve to a row on a wall panel, so
 * the grid is sized by the artwork and steps down as the screen narrows. Both
 * the listing and the loading skeleton use it, which is what keeps the page
 * from changing width under the reader while the first page arrives.
 */
const MUSIC_GRID_CLASS = 'grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8 2xl:grid-cols-12';

/**
 * A cover, in the square shape Music Assistant stores it in: the image is
 * cropped from the centre rather than stretched, and an item with no artwork at
 * all keeps the same square and shows the note glyph, which is what holds the
 * grid's columns level. The corners are rounded here rather than on the card,
 * because the card has no background of its own to round.
 */
function ItemArtwork({ src }: { src: string }) {
  if (!src) {
    return (
      <span aria-hidden="true" className="grid aspect-square w-full place-items-center rounded-xl bg-surface text-text-dim">
        <MusicNoteIcon className="h-8 w-8" />
      </span>
    );
  }
  return <img src={src} alt="" loading="lazy" className="aspect-square w-full rounded-xl object-cover" />;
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
    favorites: <path d="M12 20.5 4.8 13.6a4.6 4.6 0 0 1 6.5-6.5l.7.7.7-.7a4.6 4.6 0 0 1 6.5 6.5Z" />,
    playlists: (
      <>
        <path d="M4 6h11M4 12h11M4 18h7" />
        <path d="M19 8v10l-3-1" />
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
        <path d="M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3Z" />
        <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      </>
    ),
  };
  return (
    <svg className="h-[1.15rem] w-[1.15rem] shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[section]}
    </svg>
  );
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
  const subtitle = starting ? 'Starting…' : musicCardSubtitle(item);
  return (
    // The whole card is the control: the mockup shows a bare cover with two
    // lines under it and no button on top, so the tap that starts the item
    // lands anywhere on it.
    <button
      type="button"
      aria-label={`Play ${item.name}`}
      disabled={disabled || starting}
      onClick={() => onPlay(item)}
      className="group/card min-w-0 text-left transition-opacity disabled:opacity-40"
    >
      <span className="relative block">
        <ItemArtwork src={item.artwork} />
        {/* A cover at rest carries no chrome, so the badge arrives with the
            pointer or the keyboard, and stays put while the command is in
            flight so the card that was tapped answers. */}
        <span
          aria-hidden="true"
          className={`absolute inset-0 grid place-items-center rounded-xl bg-canvas/50 opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-visible/card:opacity-100 ${starting ? 'opacity-100' : ''}`}
        >
          {starting ? (
            <svg className="h-6 w-6 animate-spin text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 12a9 9 0 1 1-6.2-8.6" />
            </svg>
          ) : (
            <svg className="h-7 w-7 text-text-bright" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </span>
      </span>
      {/* Cards are barely wider than a cover at the widest layout, so both
          lines are kept short and cut off with an ellipsis rather than
          wrapping and pushing the rows below them out of step. */}
      <span className="mt-2 block min-w-0">
        <span className="block truncate text-base font-semibold text-text-bright">{item.name}</span>
        {subtitle && <span className="block truncate text-sm text-text-dim">{subtitle}</span>}
      </span>
    </button>
  );
}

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
 * still appears, the Sort control asks the upstream for the order it shows,
 * and 'Load more' walks the rest of a large library with the server's paging
 * contract. Every control is disabled while the browser is offline, while a
 * command is in flight, or when the server has no usable speaker for this
 * session, and each failure is explained in words a family member can act on.
 */
export function Music() {
  // music.control is what lets this session write to the speakers. A kid
  // session browses read-only by default, and the view folds the permission
  // into controlsEnabled so every control greys out together.
  const { hasPermission } = useAuth();
  const canControl = hasPermission('music.control');
  const [preferredPlayer, setPreferredPlayer] = useState(readStoredPlayer);
  const [section, setSection] = useState<MusicSectionId>('favorites');
  // Recently added first, which is what the screen looks like on a fresh
  // install: the newest things in the library are the ones worth finding.
  const [sort, setSort] = useState<MusicSort>('added');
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

  // One cache key per search term and order, so returning to the browse view -
  // or to a term that was already typed - reuses the library instead of
  // re-requesting it on every tap.
  const libraryKey = musicLibraryPath({ ...(searchQuery ? { search: searchQuery } : {}), limit: MUSIC_PAGE_SIZE, sort });
  const favoritesKey = musicLibraryPath({
    ...(searchQuery ? { search: searchQuery } : {}),
    favorites: true,
    limit: MUSIC_FAVORITES_LIMIT,
    sort,
  });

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
          // The order is asked for again on every page, because a listing
          // that is being walked one page at a time has to stay in the order
          // the control chose - and the server pages whatever that order is.
          sort,
          // One offset walks all three collections, because the server answers
          // playlists, albums and artists with the same paging parameters: the
          // page after the last one this screen fetched is the next page for
          // all of them.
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
  }, [online, loadingMore, searchQuery, sort, extraPages.length]);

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
  const nowPlayingLines = musicNowPlayingLines(view);
  const volumeValue = musicVolumeSliderValue(view, volumeDraft);

  const activeSection = MUSIC_SECTIONS.find((entry) => entry.id === section) ?? MUSIC_SECTIONS[0];
  // One grid for all four tabs: favorites come from their own request, the
  // collections from the paged browse listing.
  const items = section === 'favorites' ? view.favorites : merged[section];
  const canPage = section !== 'favorites' && hasMore;
  // A search narrows the listing to something the server's counts say nothing
  // about, so everything that quotes a total falls back to the hits on screen.
  const searching = searchQuery !== '';
  const showing = musicShowingRange(section, view, items, searching);
  const emptyLabels: Record<MusicSectionId, string> = {
    favorites: view.favoritesError
      ? 'The favorites list could not be loaded, so this section may be empty even though favorites exist.'
      : searching
        ? 'No favorite matches that search.'
        : 'Nothing is marked favorite yet. Star an item in Music Assistant and it appears here.',
    playlists: searching ? 'No playlist matches that search.' : 'No playlists in Music Assistant yet.',
    albums: searching ? 'No album matches that search.' : 'No albums in Music Assistant yet.',
    artists: searching ? 'No artist matches that search.' : 'No artists in Music Assistant yet.',
  };
  // A track with no known length has nothing to measure against, which is how
  // live radio arrives: the bar leaves the progress row out rather than
  // printing a clock that runs up against zero.
  const showProgress = Boolean(nowPlaying && nowPlaying.duration > 0);
  const progress = musicProgressPercent(nowPlaying?.elapsed ?? 0, nowPlaying?.duration ?? 0);

  return (
    <div className="flex min-h-full flex-col gap-4 p-[var(--page-gutter)] md:h-full md:min-h-0">
      <div className="horizon-page-header flex shrink-0 flex-wrap items-center gap-4">
        {/* The mockup opens the page with a cover-sized mark rather than a bare
            title: at kiosk distance it is what says 'this is the music room'
            before any of the words are legible. */}
        <span
          aria-hidden="true"
          className="grid size-[4.5rem] shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand to-brand-strong text-white shadow-lg"
        >
          <MusicNoteIcon className="h-9 w-9" />
        </span>
        <div className="min-w-0">
          <h1 className="text-[2.75rem] leading-[1.1] font-bold text-text-bright">Music</h1>
          <p className="mt-1 flex min-w-0 items-center gap-2 text-lg text-text-dim">
            {/* A bullet, not a status light: the pill across the row already says
                whether this is online, and a green dot beside 'Playing on' would
                claim a track is playing when nothing is. */}
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-brand" />
            {view.players.length === 0 ? 'No speaker has been approved for music yet' : `Playing on ${speakerName}`}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-3">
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
          {/* Search and the four library tabs share one row: the tabs switch
              what the screen shows, so they belong beside the box that narrows
              it rather than stacked above and below it. */}
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            <form
              role="search"
              className="relative min-w-0 flex-1"
              onSubmit={(event) => {
                event.preventDefault();
                setSearchQuery(searchDraft.trim());
              }}
            >
              <label className="sr-only" htmlFor="music-search">
                Search playlists, albums and artists
              </label>
              <svg
                className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-text-dim"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.8}
                strokeLinecap="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="m16.5 16.5 4 4" />
              </svg>
              <input
                id="music-search"
                type="search"
                placeholder="Search playlists, albums and artists"
                value={searchDraft}
                maxLength={MUSIC_SEARCH_MAX_CHARS}
                disabled={view.offline}
                onChange={(event) => setSearchDraft(event.target.value)}
                className={`${MUSIC_TOUCH_TARGET_CLASS} h-14 w-full rounded-control bg-surface-lighter pl-12 pr-4 text-lg text-text-bright placeholder:text-text-dim disabled:opacity-40`}
              />
            </form>
            {/* Four loose pills rather than one segmented box: the mockup gives
                each tab the same width and fills only the one in use, which
                makes the current section obvious from across a room. */}
            <div role="group" aria-label="Library sections" className="ml-auto grid shrink-0 grid-cols-4 gap-3 md:w-[52rem]">
              {MUSIC_SECTIONS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={section === entry.id}
                  onClick={() => setSection(entry.id)}
                  className={`inline-flex ${MUSIC_TOUCH_TARGET_CLASS} items-center justify-center gap-2 rounded-control px-4 text-lg font-semibold transition-colors ${section === entry.id ? 'bg-brand/55 text-white' : 'text-text-dim hover:bg-surface-light'}`}
                >
                  <SectionIcon section={entry.id} />
                  {entry.label}
                </button>
              ))}
            </div>
          </div>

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
            <div className="min-h-0 flex-1 md:overflow-y-auto" aria-busy="true">
              <div className={`${MUSIC_GRID_CLASS} rounded-card border border-border-subtle border-t-border bg-surface-light/40 p-6`}>
                {Array.from({ length: 12 }, (_, index) => (
                  <div key={index} className="aspect-square animate-pulse rounded-xl bg-surface" />
                ))}
              </div>
            </div>
          ) : (
            /* The page stops here: the listing owns the rest of the height and
               scrolls inside it, so the now-playing bar keeps its place at the
               bottom while covers move behind it. */
            <div className="flex min-h-0 flex-1 flex-col md:overflow-y-auto">
              {/* A favorites request that fails must not read as 'nothing is
                  marked favorite yet'. The message is only set when nothing is
                  cached behind it, so a stale listing stays quiet, and it
                  belongs to the tab it describes: a favorites failure says
                  nothing about the albums on screen. */}
              {section === 'favorites' && view.favoritesError && (
                <p role="alert" className="mb-3 text-sm text-negative">
                  {view.favoritesError}
                </p>
              )}
              {/* Everything below the tabs - the heading, the covers and the
                  line that says how much of the collection is on screen - sits
                  in one raised panel, which is what separates the listing from
                  the search row above it in the mockup. */}
              <section
                aria-labelledby="music-section-heading"
                className="flex flex-col gap-5 rounded-card border border-border-subtle border-t-border bg-surface-light/40 p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-baseline gap-3">
                    <h2 id="music-section-heading" className="text-[2rem] leading-tight font-bold text-text-bright">
                      {activeSection.label}
                    </h2>
                    <span className="text-lg text-text-dim">
                      {musicCountLabel(musicSectionCount(section, view, items.length, searching))}
                    </span>
                  </div>
                  {/* The sort control is written as a sentence rather than a
                      boxed field: it is a quiet setting of this heading, not a
                      control competing with the covers below it. */}
                  <div className="flex items-center gap-1">
                    <span className="text-lg text-text-dim">Sort:</span>
                    <Select
                      aria-label="Sort the listing"
                      className={`${MUSIC_TOUCH_TARGET_CLASS} border-transparent! bg-transparent! text-lg text-text-dim`}
                      value={sort}
                      disabled={view.offline}
                      onValueChange={(value) => setSort(value as MusicSort)}
                    >
                      {MUSIC_SORTS.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                </div>

                {items.length === 0 ? (
                  <p className="rounded-xl bg-canvas/30 p-4 text-sm text-text-dim">{emptyLabels[section]}</p>
                ) : (
                  <div className={MUSIC_GRID_CLASS}>
                    {items.map((item) => (
                      <MediaCard key={item.uri} item={item} disabled={controlsDisabled} starting={busyKey === item.uri} onPlay={playItem} />
                    ))}
                  </div>
                )}

                {/* The line under a listing says which slice of the collection
                    is on screen, and 'Load more' - which the mockup leaves out,
                    because a mockup is one screen - is how the rest of a
                    collection larger than one page is still reachable. The
                    mockup still decides where they sit: the count beside the
                    control, the control itself a bordered box at the edge. */}
                {(canPage || showing || moreError) && (
                  <div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-3">
                    {showing && <p className="text-base text-text-dim">{showing}</p>}
                    <div className="flex items-center gap-3">
                      {canPage && (
                        <button
                          type="button"
                          onClick={loadMore}
                          disabled={loadingMore || !online}
                          className={`inline-flex ${MUSIC_TOUCH_TARGET_CLASS} items-center rounded-control border border-border px-5 text-base font-medium text-text-bright transition-colors hover:bg-surface-light disabled:opacity-40`}
                        >
                          {loadingMore ? 'Loading…' : 'Load more'}
                        </button>
                      )}
                      {moreError && (
                        <p role="alert" className="text-sm text-negative">
                          {moreError}
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}

      {/* The mockup draws the player as its own floating panel rather than a
          strip welded to the bottom of the screen: it is a different thing from
          the library above it, and the gap between them is what says so. */}
      <section
        aria-label="Now playing"
        className="shrink-0 flex flex-wrap items-center gap-4 rounded-card border border-border-subtle bg-surface-light/70 p-4"
      >
        {nowPlaying?.artwork ? (
          <img src={nowPlaying.artwork} alt="" className="size-16 shrink-0 rounded-xl object-cover" />
        ) : (
          <span aria-hidden="true" className="grid size-16 shrink-0 place-items-center rounded-xl bg-surface text-text-dim">
            <MusicNoteIcon className="h-7 w-7" />
          </span>
        )}
        {/* The track credit keeps the width the mockup gives it instead of
            stretching, which is what parks the transport buttons just after it
            rather than drifting to the middle of the bar. */}
        <div className="min-w-0 flex-1 md:w-[24rem] md:flex-none">
          <p className="truncate text-2xl font-semibold text-text-bright">{nowPlayingLines.title}</p>
          <p className="truncate text-lg text-text-dim">{nowPlayingLines.subtitle}</p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Previous"
            disabled={controlsDisabled}
            onClick={() => sendAction('previous')}
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} size-14 place-items-center rounded-full text-text-bright transition-colors hover:bg-surface-light disabled:opacity-40`}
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
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} size-14 place-items-center rounded-full bg-brand/55 text-white transition-colors hover:bg-brand/70 disabled:opacity-40`}
          >
            {view.playing ? (
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5h3v14H8zM13 5h3v14h-3z" />
              </svg>
            ) : (
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M8 5v14l11-7z" />
              </svg>
            )}
          </button>
          <button
            type="button"
            aria-label="Next"
            disabled={controlsDisabled}
            onClick={() => sendAction('next')}
            className={`grid ${MUSIC_TOUCH_TARGET_CLASS} size-14 place-items-center rounded-full text-text-bright transition-colors hover:bg-surface-light disabled:opacity-40`}
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M5 4l10 8-10 8V4Z" />
              <path d="M19 4v16" />
            </svg>
          </button>
        </div>
        {showProgress && (
          <div className="order-last flex w-full items-center gap-3 md:order-none md:ml-auto md:w-[32rem]">
            <span className="w-11 shrink-0 text-right text-base tabular-nums text-text-dim">{musicTimeLabel(nowPlaying?.elapsed ?? 0)}</span>
            <div
              role="progressbar"
              aria-label="Playback progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress)}
              className="relative h-1.5 min-w-16 flex-1 rounded-full bg-surface-lighter"
            >
              {/* The clock only moves once every few seconds, so the bar is
                  eased between readings instead of jumping the whole width of
                  a track at once. The knob rides on its end so the point reached
                  is legible as a place rather than as a length of colour. */}
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-brand transition-[width] duration-1000 ease-linear"
                style={{ width: `${progress}%` }}
              >
                <span aria-hidden="true" className="absolute right-0 top-1/2 size-3 translate-x-1/2 -translate-y-1/2 rounded-full bg-white" />
              </div>
            </div>
            <span className="w-11 shrink-0 text-base tabular-nums text-text-dim">{musicTimeLabel(nowPlaying?.duration ?? 0)}</span>
          </div>
        )}
        {/* The slider is the whole control: the number beside it already names
            what it does, which is what the mockup relies on. */}
        <div className="flex items-center gap-3">
          <input
            id="music-volume"
            type="range"
            min={MUSIC_VOLUME_MIN}
            max={MUSIC_VOLUME_MAX}
            step={1}
            value={volumeValue}
            style={{ '--range-progress': `${volumeValue}%` } as CSSProperties}
            disabled={controlsDisabled}
            aria-label={`Volume for ${speakerName}`}
            aria-valuetext={musicVolumeReadout(view, volumeDraft)}
            onChange={(event) => nudgeVolume(Number(event.target.value))}
            onPointerUp={() => commitVolume(volumeDraft)}
            onBlur={() => commitVolume(volumeDraft)}
            className={`${MUSIC_TOUCH_TARGET_CLASS} w-36 horizon-range`}
          />
          <span className="w-11 text-right text-base tabular-nums text-text-dim">{musicVolumeReadout(view, volumeDraft)}</span>
        </div>
      </section>
    </div>
  );
}
