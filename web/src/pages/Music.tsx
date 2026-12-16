import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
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
  musicHasNextPage,
  musicIsNotConfigured,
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
import { useShell } from '../contexts/ShellContext';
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
  return <img src={src} alt="" loading="lazy" decoding="async" className="aspect-square w-full rounded-xl object-cover" />;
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
    // The play badge is decorative; the entire card is one touch target.
    <button
      type="button"
      aria-label={`Play ${item.name}`}
      disabled={disabled || starting}
      onClick={() => onPlay(item)}
      className={`group/card min-w-0 self-start text-left disabled:opacity-65 ${MUSIC_TOUCH_TARGET_CLASS}`}
    >
      <span className="relative block">
        <ItemArtwork src={item.artwork} />
        <span aria-hidden="true" className="absolute right-1.5 bottom-1.5 grid size-[1.875rem] place-items-center rounded-full bg-[#081929]/90 text-white group-hover/card:bg-brand-strong group-focus-visible/card:bg-brand-strong">
          {starting ? (
            <svg className="h-6 w-6 animate-spin text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}>
              <path d="M21 12a9 9 0 1 1-6.2-8.6" />
            </svg>
          ) : (
            <svg className="size-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          )}
        </span>
      </span>
      {/* Cards are barely wider than a cover at the widest layout, so both
          lines are kept short and cut off with an ellipsis rather than
          wrapping and pushing the rows below them out of step. */}
      <span className="mt-1.5 block min-h-9 min-w-0 px-1.5">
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

export function Music() {
  const { hasPermission } = useAuth();
  const canControl = hasPermission('music.control');
  const [preferredPlayer, setPreferredPlayer] = useState(readStoredPlayer);
  const [section, setSection] = useState<MusicSectionId>('playlists');
  const [sort, setSort] = useState<MusicSort>('added');
  const [searchDraft, setSearchDraft] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [busyKey, setBusyKey] = useState('');
  const [commandError, setCommandError] = useState('');
  const [page, setPage] = useState(0);
  const [online, setOnline] = useState(() => navigator.onLine);
  const [visible, setVisible] = useState(() => !document.hidden);
  const { musicSpeakerSlot } = useShell();
  const volumeTimer = useRef<number | null>(null);
  const pendingVolume = useRef<number | null>(null);
  const draggingVolume = useRef(false);
  const commandPending = useRef(false);
  const listTop = useRef<HTMLDivElement>(null);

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
      if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
    };
  }, []);

  const applySearch = useCallback((term: string) => {
    if (term === searchQuery) return;
    setSearchQuery(term);
    setPage(0);
  }, [searchQuery]);

  useEffect(() => {
    const timer = window.setTimeout(() => applySearch(searchDraft.trim()), MUSIC_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [applySearch, searchDraft]);

  useEffect(() => {
    if (listTop.current) listTop.current.scrollTop = 0;
  }, [page, section, searchQuery, sort]);

  const searching = searchQuery !== '';
  const libraryKey = musicLibraryPath({
    section,
    search: searchQuery,
    limit: section === 'favorites' ? MUSIC_FAVORITES_LIMIT : MUSIC_PAGE_SIZE,
    sort,
    ...(page > 0 ? { offset: MUSIC_PAGE_SIZE * page } : {}),
  });
  const persistLibrary = page === 0 && !searching && sort === 'added';
  const storedLibrary = useMemo(() => persistLibrary ? readStoredLibrary(libraryKey) : null, [libraryKey, persistLibrary]);
  const storedSpeakers = useMemo(() => readStoredLibrary(SPEAKERS_KEY), []);
  const library = useQuery<MusicLibraryResponse>(libraryKey, () => api.get(libraryKey), {
    enabled: online,
    staleTime: MUSIC_LIBRARY_CACHE_MS,
  });
  const speakers = useQuery<MusicLibraryResponse>(SPEAKERS_KEY, () => api.get(SPEAKERS_KEY), {
    enabled: online && visible,
    staleTime: MUSIC_LIBRARY_CACHE_MS,
    refetchInterval: MUSIC_LIBRARY_CACHE_MS,
  });
  useEffect(() => {
    if (persistLibrary && library.data) writeStoredLibrary(libraryKey, library.data);
  }, [libraryKey, library.data, persistLibrary]);
  useEffect(() => {
    if (speakers.data) writeStoredLibrary(SPEAKERS_KEY, speakers.data);
  }, [speakers.data]);

  const libraryData = library.data ?? storedLibrary;
  const playerData = speakers.data ?? storedSpeakers;
  const selectedPlayer = selectMusicPlayerId(playerData?.players ?? [], preferredPlayer);
  const statusKey = selectedPlayer ? musicNowPlayingPath(selectedPlayer) : null;
  const status = useQuery<MusicNowPlaying>(statusKey, () => api.get(musicNowPlayingPath(selectedPlayer)), {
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
    if (!view.controlsEnabled || !navigator.onLine || commandPending.current) return;
    commandPending.current = true;
    setBusyKey(key);
    setCommandError('');
    try {
      await api.post<MusicCommandResponse>(path, body);
      if (statusKey) invalidateQuery(statusKey);
    } catch (err) {
      setCommandError(musicErrorMessage(err));
    } finally {
      commandPending.current = false;
      setBusyKey('');
    }
  }, [statusKey, view.controlsEnabled]);

  const playItem = useCallback((item: MusicLibraryItem) => (
    runCommand(item.uri, MUSIC_PLAY_PATH, musicPlayBody(selectedPlayer, item.uri))
  ), [runCommand, selectedPlayer]);

  const commitVolume = useCallback(async () => {
    if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
    volumeTimer.current = null;
    const value = pendingVolume.current;
    if (value === null) return;
    pendingVolume.current = null;
    await runCommand('volume', MUSIC_CONTROL_PATH, musicVolumeBody(selectedPlayer, value));
    if (pendingVolume.current === null) setVolumeDraft(null);
  }, [runCommand, selectedPlayer]);

  const endVolumeDrag = () => {
    draggingVolume.current = false;
    void commitVolume();
  };

  const errorPanel = musicIsNotConfigured(library.error) || (speakers.error && !playerData)
    ? musicErrorPanel(library.error, libraryData)
    : null;
  const warning = commandError || (status.error && !status.data && musicErrorMessage(status.error)) ||
    (speakers.error && musicErrorMessage(speakers.error)) || (libraryData && library.error && musicErrorMessage(library.error));
  const speakerName = view.selectedPlayerName || 'your speaker';
  const nowPlaying = view.nowPlaying;
  const nowPlayingLines = musicNowPlayingLines(view);
  const volumeValue = musicVolumeSliderValue(view, volumeDraft);
  const activeSection = MUSIC_SECTIONS.find((entry) => entry.id === section) ?? MUSIC_SECTIONS[0];
  const items = section === 'favorites' ? view.favorites : (libraryData?.[section] ?? []);
  const hasNext = (page + 1) * MUSIC_PAGE_SIZE <= 10_000 && musicHasNextPage(section, view, items.length, page, MUSIC_PAGE_SIZE, searching);
  const canPage = section !== 'favorites' && (page > 0 || hasNext);
  const showing = musicShowingRange(section, view, items, searching, page, MUSIC_PAGE_SIZE);
  const progress = musicProgressPercent(nowPlaying?.elapsed ?? 0, nowPlaying?.duration ?? 0);
  const playAction = view.playing ? 'pause' : 'play';
  const speakerPicker = view.players.length > 0 && (
    <div className="music-speaker-picker relative min-w-0">
      <svg className="pointer-events-none absolute inset-y-0 left-3 my-auto size-5 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="3"/><circle cx="12" cy="14" r="3"/><path d="M12 6h.01" strokeLinecap="round"/></svg>
      <Select aria-label="Speaker"
        className={`${MUSIC_TOUCH_TARGET_CLASS} music-speaker-select music-select-target`}
        value={selectedPlayer}
        disabled={view.offline || busyKey !== ''}
        onValueChange={(playerId) => {
          if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
          pendingVolume.current = null;
          draggingVolume.current = false;
          setVolumeDraft(null);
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
      <header className="music-heading flex shrink-0 items-center gap-5 sm:gap-6">
        <span aria-hidden="true" className="music-mark grid size-14 shrink-0 place-items-center rounded-[1.2rem] text-white sm:size-[4.5rem]">
          <MusicNoteIcon className="size-9" />
        </span>
        <div className="min-w-0">
          <h1 className="music-title text-4xl leading-none font-bold sm:text-[2.75rem]">Music</h1>
          <p className="mt-1 flex min-w-0 items-center gap-2.5 text-base leading-6 text-text-dim sm:text-lg sm:leading-6">
            <span aria-hidden="true" className={`size-3 shrink-0 rounded-full ${view.playing && online ? 'bg-positive' : 'bg-text-dim/50'}`} />
            <span className="truncate">{view.offline ? 'Offline — controls are paused' : !selectedPlayer ? 'No speaker selected' : view.playing ? `Playing on ${speakerName}` : `Listening on ${speakerName}`}</span>
          </p>
        </div>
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
          {!canControl && <p className="music-notice text-sm text-text-dim">This screen can browse the library, but only an adult can start playback or change the volume.</p>}

          <section aria-labelledby="music-section-heading" className="music-library" aria-busy={library.loading}>
            <div className="music-library-heading flex flex-wrap items-center justify-between gap-x-3">
              <div className="flex min-w-0 items-baseline gap-3 sm:gap-5">
                <h2 id="music-section-heading" className="text-xl leading-tight font-bold text-text-bright sm:text-[1.625rem]">{activeSection.label}</h2>
                {libraryData && <span className="text-sm text-text-dim sm:text-base">{musicCountLabel(musicSectionCount(section, view, items.length, searching))}</span>}
              </div>
              <div className="flex items-center gap-1 text-sm sm:text-base">
                <span className="text-text-dim">Sort:</span>
                <Select aria-label="Sort the listing" value={sort} disabled={view.offline} onValueChange={(value) => { setSort(value as MusicSort); setPage(0); }}
                  className={`${MUSIC_TOUCH_TARGET_CLASS} music-select-target border-transparent! bg-transparent! text-text-bright`}
                >
                  {MUSIC_SORTS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
                </Select>
              </div>
            </div>
            <div ref={listTop} className="music-library-scroll">
              {library.loading && !libraryData ? (
                <div className={MUSIC_GRID_CLASS} aria-hidden="true">
                  {Array.from({ length: MUSIC_PAGE_SIZE }, (_, index) => <div key={index} className="aspect-square animate-pulse rounded-xl bg-surface-light" />)}
                </div>
              ) : library.error && !libraryData ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-negative">
                  <p>{view.favoritesError || musicErrorMessage(library.error)}</p>
                  <button type="button" onClick={library.refetch}
                    className={`rounded-control bg-surface-light px-4 text-text-bright ${MUSIC_TOUCH_TARGET_CLASS}`}
                  >Try again</button>
                </div>
              ) : items.length ? (
                <div className={MUSIC_GRID_CLASS}>
                  {items.map((item) => <MediaCard key={item.uri} item={item} disabled={controlsDisabled} starting={busyKey === item.uri} onPlay={playItem} />)}
                </div>
              ) : (
                <p className="rounded-xl bg-canvas/30 p-4 text-sm text-text-dim">{!online && !libraryData ? 'This listing is not available offline.' : searching ? 'No matches in this section.' : section === 'favorites' ? 'Star something in Music Assistant to see it here.' : `No ${section} in Music Assistant yet.`}</p>
              )}
            </div>
            {(canPage || showing) && (
              <footer className="music-library-footer flex items-center justify-end gap-x-3 sm:gap-x-7">
                {showing && <p className="text-sm text-text-dim sm:text-base">{showing}</p>}
                {canPage && (
                  <div className="flex items-center gap-2">
                    <PagerArrow direction="previous" disabled={page === 0 || !online || library.loading} onTurn={() => setPage(page - 1)} />
                    <PagerArrow direction="next" disabled={!hasNext || !online || library.loading} onTurn={() => setPage(page + 1)} />
                  </div>
                )}
              </footer>
            )}
          </section>
        </>
      )}

      <section aria-label="Now playing" className="music-player" data-progress={Boolean(nowPlaying?.duration)}>
        <div className="music-track flex min-w-0 items-center gap-3 sm:gap-[1.35rem]">
          {nowPlaying?.artwork ? (
            <img src={nowPlaying.artwork} alt="" decoding="async" className="size-12 shrink-0 rounded-xl object-cover sm:size-[3.75rem]" />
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
            <span className="shrink-0 text-right text-base tabular-nums text-text-dim">{musicTimeLabel(nowPlaying.elapsed)}</span>
            <div role="progressbar" aria-label="Playback progress" aria-valuenow={Math.round(progress)} className="relative h-1.5 flex-1 rounded-full bg-[#253b54]">
              <div className="absolute inset-y-0 left-0 rounded-full bg-brand transition-[width] duration-1000 ease-linear motion-reduce:transition-none" style={{ width: `${progress}%` }}>
                <span aria-hidden="true" className="absolute right-0 top-1/2 size-4 translate-x-1/2 -translate-y-1/2 rounded-full bg-white" />
              </div>
            </div>
            <span className="shrink-0 text-base tabular-nums text-text-dim">{musicTimeLabel(nowPlaying.duration)}</span>
          </div>
        )}
        <div className="music-volume flex min-w-0 items-center gap-2.5">
          <svg className="size-6 shrink-0 text-text-bright" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 9h4l4-4v14l-4-4H3zm12-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/></svg>
          <input id="music-volume" type="range" min={MUSIC_VOLUME_MIN} max={MUSIC_VOLUME_MAX} step={1} value={volumeValue}
            style={{ '--range-progress': `${volumeValue}%` } as CSSProperties}
            disabled={controlsDisabled}
            aria-label={`Volume for ${speakerName}`}
            aria-valuetext={musicVolumeReadout(view, volumeDraft)}
            onChange={(event) => {
              const value = Number(event.target.value);
              pendingVolume.current = value;
              setVolumeDraft(value);
              if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
              if (!draggingVolume.current) volumeTimer.current = window.setTimeout(commitVolume, MUSIC_VOLUME_COMMIT_MS);
            }}
            onPointerDown={() => {
              draggingVolume.current = true;
              if (volumeTimer.current !== null) window.clearTimeout(volumeTimer.current);
            }}
            onPointerUp={endVolumeDrag}
            onPointerCancel={endVolumeDrag}
            onBlur={endVolumeDrag}
            className={`${MUSIC_TOUCH_TARGET_CLASS} w-0 flex-1 horizon-range`}
          />
          <span className="w-10 shrink-0 text-right text-sm tabular-nums text-text-dim sm:text-base">{musicVolumeReadout(view, volumeDraft)}</span>
        </div>
      </section>
    </div>
  );
}
