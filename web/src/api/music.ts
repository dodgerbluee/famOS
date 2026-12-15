// The Music Assistant surface of the API client, kept apart from client.ts.
//
// Everything here is pure: no fetch, no JSX, no import.meta.env and no DOM at
// module scope, so web/test/musicPage.test.mjs can load it under
// node --experimental-strip-types and exercise the rules the Music page applies.
// That is the reason it lives in its own module rather than at the bottom of
// client.ts: the alternative was bending client.ts itself around the test
// runner, which would leave a production module carrying test-harness
// accommodations. The shapes mirror server/internal/api/music.go exactly. The
// browser names a library item and an action; the server owns the Music
// Assistant commands, the speaker allowlist and the bearer token, so nothing
// here may name a command, a remote stream or a speaker the server has not
// approved.

export const MUSIC_LIBRARY_PATH = '/api/music/library';
export const MUSIC_NOW_PLAYING_PATH = '/api/music/now-playing';
export const MUSIC_PLAY_PATH = '/api/music/play';
export const MUSIC_CONTROL_PATH = '/api/music/control';

/** The collection only changes when someone edits it, so one screen may reuse it briefly. */
export const MUSIC_LIBRARY_CACHE_MS = 60_000;

/** How often the now-playing bar asks the selected speaker what it is doing. */
export const MUSIC_STATUS_POLL_MS = 5_000;

/** Keystrokes are collected for this long before the library is searched again. */
export const MUSIC_SEARCH_DEBOUNCE_MS = 350;

/** The server refuses a longer search, so the input stops here instead. */
export const MUSIC_SEARCH_MAX_CHARS = 100;

/**
 * The browse listing asks for this many playlists and artists per request -
 * the server's own default - and a 'Load more' button walks the rest with
 * `offset`, so a library larger than one page stays reachable without search.
 */
export const MUSIC_PAGE_SIZE = 50;

/**
 * Favorites are fetched in their own request at the server's maximum page, so
 * a starred playlist or artist outside the first browse page still lands in
 * the Family favorites section.
 */
export const MUSIC_FAVORITES_LIMIT = 200;

/**
 * A keyboard nudge posts one volume command once the slider has been still
 * this long; a drag posts it the moment the finger lifts.
 */
export const MUSIC_VOLUME_COMMIT_MS = 400;

/**
 * How old a saved library may be and still paint on an offline reload. The
 * collection changes rarely, so a day is generous but not forever.
 */
export const MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Where the last library for each request is kept between reloads. */
export const MUSIC_LIBRARY_STORAGE_PREFIX = 'famos.music.library.';

/**
 * One touch-target size for every music control. The literal class lives here
 * so Tailwind generates it and a stray smaller target cannot slip in; the page
 * interpolates the constant. Both dimensions are floored, so a control can
 * never be 48 px tall yet narrower than a thumb - the speaker picker relies
 * on the width floor rather than its own content.
 */
export const MUSIC_TOUCH_TARGET_PX = 48;
export const MUSIC_TOUCH_TARGET_CLASS = 'min-h-[48px] min-w-[48px]';

export const MUSIC_VOLUME_MIN = 0;
export const MUSIC_VOLUME_MAX = 100;

/** The only playback states the server forwards; anything upstream reads as idle. */
export type MusicPlaybackState = 'playing' | 'paused' | 'stopped' | 'idle' | 'unavailable';

/** The only queue actions the server will run. Seek, power and pause_all stay upstream. */
export type MusicPlaybackAction = 'play' | 'pause' | 'next' | 'previous';

export interface MusicLibraryItem {
  uri: string;
  name: string;
  favorite: boolean;
  artwork: string;
}

/** One speaker this session may select. The server builds this list from its allowlist. */
export interface MusicPlayerRef {
  id: string;
  name: string;
  default: boolean;
  available: boolean;
}

export interface MusicLibraryResponse {
  playlists: MusicLibraryItem[];
  artists: MusicLibraryItem[];
  players: MusicPlayerRef[];
}

export interface MusicNowPlaying {
  playerId: string;
  playerName: string;
  track: string;
  artist: string;
  artwork: string;
  state: MusicPlaybackState;
  /** Null when the speaker never reported a level: unknown must not read as off. */
  volume: number | null;
  available: boolean;
}

export interface MusicCommandResponse {
  status: string;
  playerId: string;
  action?: string;
  uri?: string;
  volume?: number;
}

export interface MusicLibraryQuery {
  search?: string;
  favorites?: boolean;
  limit?: number;
  offset?: number;
}

/**
 * Builds one library request. An unset parameter is left out entirely rather
 * than sent empty, which is what the server's own defaults expect.
 */
export function musicLibraryPath(query: MusicLibraryQuery = {}): string {
  const params = new URLSearchParams();
  const search = (query.search ?? '').trim();
  if (search) params.set('search', search);
  if (query.favorites !== undefined) params.set('favorites', String(query.favorites));
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  const encoded = params.toString();
  return encoded ? `${MUSIC_LIBRARY_PATH}?${encoded}` : MUSIC_LIBRARY_PATH;
}

export function musicNowPlayingPath(playerId: string): string {
  return `${MUSIC_NOW_PLAYING_PATH}?player=${encodeURIComponent(playerId)}`;
}

/** Write bodies are exact: the server rejects a body with any unknown field. */
export function musicPlayBody(playerId: string, uri: string): { uri: string; player: string } {
  return { uri, player: playerId };
}

export function musicActionBody(playerId: string, action: MusicPlaybackAction): { action: string; player: string } {
  return { action, player: playerId };
}

/**
 * The body for one volume change. The number stays a whole percent, 0-100,
 * because that is the FamOS contract end to end: the slider, the readout and
 * the server all work in percents. Music Assistant's own 0.0-1.0 scale is the
 * server's business, not the browser's.
 */
export function musicVolumeBody(playerId: string, volume: number): { volume: number; player: string } {
  return { volume: clampMusicVolume(volume), player: playerId };
}

/** The server refuses a volume outside 0-100, so a slider can never send one. */
export function clampMusicVolume(volume: number): number {
  if (!Number.isFinite(volume)) return MUSIC_VOLUME_MIN;
  const rounded = Math.round(volume);
  if (rounded < MUSIC_VOLUME_MIN) return MUSIC_VOLUME_MIN;
  if (rounded > MUSIC_VOLUME_MAX) return MUSIC_VOLUME_MAX;
  return rounded;
}

export function musicIsPlaying(state: string | null | undefined): boolean {
  return state === 'playing';
}

/**
 * Keeps the selection inside the server's allowlist: a speaker the session
 * picked stays selected while it is still approved, otherwise the configured
 * living-room speaker (the one flagged default) takes over. A guessed id that
 * was never approved is dropped rather than sent upstream.
 */
export function selectMusicPlayerId(players: MusicPlayerRef[], preferred: string): string {
  if (players.length === 0) return '';
  if (preferred && players.some((player) => player.id === preferred)) return preferred;
  const fallback = players.find((player) => player.default) ?? players[0];
  return fallback ? fallback.id : '';
}

/** Favorites from both lists, once each, in a stable order for the Family section. */
export function musicFavorites(items: MusicLibraryItem[]): MusicLibraryItem[] {
  const seen = new Set<string>();
  const favorites: MusicLibraryItem[] = [];
  for (const item of items) {
    if (!item.favorite || !item.uri || seen.has(item.uri)) continue;
    seen.add(item.uri);
    favorites.push(item);
  }
  return favorites.sort((a, b) => a.name.localeCompare(b.name));
}

export interface MusicViewInput {
  online: boolean;
  configured: boolean;
  library: MusicLibraryResponse | null;
  /**
   * The server's own `favorites=true` listing. Favorites come from here, not
   * from the browse page, so a starred item outside the first page of a large
   * library still reaches the Family favorites section.
   */
  favorites: MusicLibraryResponse | null;
  /**
   * The favorites request's own failure, if it has one. It is a separate
   * request from the browse listing: when it fails while the browse request
   * succeeds, the section must say the favorites could not be loaded rather
   * than claim nothing is marked favorite.
   */
  favoritesError?: unknown;
  nowPlaying: MusicNowPlaying | null;
  preferredPlayer: string;
  /**
   * Whether the signed-in session may write to the speakers at all, straight
   * from its `music.control` permission. Reads stay available without it; a
   * kid session does not hold it by default, so the screen browses read-only.
   */
  canControl: boolean;
}

/**
 * Everything the Music page renders, derived in one place so the rules are
 * testable without a DOM: which speaker is selected, what counts as playing,
 * and whether a tap may reach the speaker at all.
 */
export function musicView(input: MusicViewInput): MusicView {
  const players = input.library?.players ?? [];
  const selectedPlayer = selectMusicPlayerId(players, input.preferredPlayer);
  const selected = players.find((player) => player.id === selectedPlayer) ?? null;

  // A now-playing payload only describes the speaker it was fetched for. A
  // stale one from the previous selection must neither grey out the new
  // speaker nor claim its track is still playing.
  const status = input.nowPlaying && input.nowPlaying.playerId === selectedPlayer ? input.nowPlaying : null;
  const playerAvailable = selected !== null && selected.available && (status === null || status.available);
  const favorites = input.favorites ? musicFavorites([...input.favorites.playlists, ...input.favorites.artists]) : [];

  // A failed favorites request with nothing cached behind it is a partial
  // outage: the browse listing may be fine while the starred items are
  // simply unknown. Say so, instead of letting an empty section read as
  // 'nothing is marked favorite yet'. A failure with a cached listing
  // behind it stays quiet, because what is on screen is still real.
  const favoritesError = input.favorites === null && input.favoritesError ? musicErrorMessage(input.favoritesError) : '';

  return {
    players,
    selectedPlayer,
    selectedPlayerName: selected?.name || status?.playerName || '',
    favorites,
    favoritesError,
    playlists: input.library?.playlists ?? [],
    artists: input.library?.artists ?? [],
    // The page renders the bar from this filtered payload, never from the raw
    // fetch, so a stale speaker can never paint its track or artwork.
    nowPlaying: status,
    playing: musicIsPlaying(status?.state),
    volume: status === null || status.volume === null ? null : clampMusicVolume(status.volume),
    playerAvailable,
    controlsEnabled: input.online && input.configured && input.canControl && selectedPlayer !== '' && playerAvailable,
    offline: !input.online,
  };
}

export interface MusicView {
  players: MusicPlayerRef[];
  selectedPlayer: string;
  selectedPlayerName: string;
  favorites: MusicLibraryItem[];
  /** Non-empty when the favorites request failed with nothing cached: the section explains itself instead of reading as 'no favorites'. */
  favoritesError: string;
  playlists: MusicLibraryItem[];
  artists: MusicLibraryItem[];
  /** The now-playing payload for the selected speaker only; null when stale or absent. */
  nowPlaying: MusicNowPlaying | null;
  playing: boolean;
  /** Null when the speaker never reported a level; the readout then shows '—'. */
  volume: number | null;
  playerAvailable: boolean;
  controlsEnabled: boolean;
  offline: boolean;
}

/** Every control goes dark offline, unconfigured, mid-command, without a usable speaker, or without the music.control permission. */
export function musicControlsDisabled(view: MusicView, busyKey: string): boolean {
  return !view.controlsEnabled || busyKey !== '';
}

/**
 * The now-playing bar's headline. It reads only the filtered payload, so a
 * stale speaker's track never appears against the newly selected speaker.
 */
export function musicNowPlayingLabel(view: MusicView): string {
  const track = view.nowPlaying?.track ?? '';
  const artist = view.nowPlaying?.artist ?? '';
  if (track || view.playing) {
    return `${track || 'Unknown track'}${artist ? ` — ${artist}` : ''}`;
  }
  // The speaker's own name is shown as Music Assistant knows it - a name
  // like 'Kitchen Speaker' already says where it lives, and prefixing 'the'
  // reads wrong in front of a proper name.
  return `Nothing is playing on ${view.selectedPlayerName || 'your speaker'}`;
}

/** The slider always needs a number; an unknown level parks it at the minimum. */
export function musicVolumeSliderValue(view: MusicView, draft: number | null): number {
  return draft ?? view.volume ?? MUSIC_VOLUME_MIN;
}

/** An unknown level reads as '—', never as a misleading '0%'. */
export function musicVolumeReadout(view: MusicView, draft: number | null): string {
  const value = draft ?? view.volume;
  return value === null ? '—' : `${Math.round(value)}%`;
}

export type MusicErrorPanel = 'not-configured' | 'unavailable' | null;

/**
 * Which error surface the page shows. A failed load with a cached library
 * behind it (an offline reload) is an inline notice, not the full
 * 'unavailable' panel, so already-cached items stay on screen.
 */
export function musicErrorPanel(error: unknown, library: MusicLibraryResponse | null): MusicErrorPanel {
  if (!error) return null;
  if (musicIsNotConfigured(error)) return 'not-configured';
  return library ? null : 'unavailable';
}

export interface MusicLibraryPage {
  playlists: MusicLibraryItem[];
  artists: MusicLibraryItem[];
}

/**
 * Merges the browse page with any 'Load more' pages, keeping first-seen order
 * and dropping any uri the server repeats across pages.
 */
export function musicMergeLibraryPages(pages: (MusicLibraryResponse | null)[]): MusicLibraryPage {
  const playlists: MusicLibraryItem[] = [];
  const artists: MusicLibraryItem[] = [];
  const seenPlaylists = new Set<string>();
  const seenArtists = new Set<string>();
  for (const page of pages) {
    for (const item of page?.playlists ?? []) {
      if (!item.uri || seenPlaylists.has(item.uri)) continue;
      seenPlaylists.add(item.uri);
      playlists.push(item);
    }
    for (const item of page?.artists ?? []) {
      if (!item.uri || seenArtists.has(item.uri)) continue;
      seenArtists.add(item.uri);
      artists.push(item);
    }
  }
  return { playlists, artists };
}

/** A full page means there is probably another one behind it; a short page ends the listing. */
export function musicHasMorePage(page: MusicLibraryResponse | null, limit: number): boolean {
  if (!page || limit <= 0) return false;
  return (page.playlists?.length ?? 0) >= limit || (page.artists?.length ?? 0) >= limit;
}

/**
 * The same rule across a browse page and every 'Load more' page after it,
 * applied to the newest page and to nothing older.
 *
 * Paging is shared between the two kinds on purpose: one library request
 * carries one `offset`, and the server answers playlists and artists with it,
 * so the walk cannot advance one kind past the other. What that leaves to get
 * wrong is the button itself. Asking whether *any* page was full keeps 'Load
 * more' on screen forever - the first page of a 60-playlist collection was
 * full, and stays full in the history, even after the second page comes back
 * with ten items and nothing left. Only the newest page can say whether there
 * is anything behind it, so only the newest page is asked.
 */
export function musicHasMorePages(pages: (MusicLibraryResponse | null)[], limit: number): boolean {
  let newest: MusicLibraryResponse | null = null;
  for (const page of pages) {
    if (page) newest = page;
  }
  return musicHasMorePage(newest, limit);
}

interface StoredLibrary {
  savedAt: number;
  data: MusicLibraryResponse;
}

function isStoredLibraryItem(item: unknown): item is MusicLibraryItem {
  const value = item as Partial<MusicLibraryItem> | null;
  return value !== null && typeof value === 'object' && typeof value.uri === 'string' && value.uri !== '' && typeof value.name === 'string' && value.name !== '';
}

function isStoredPlayerRef(item: unknown): item is MusicPlayerRef {
  const value = item as Partial<MusicPlayerRef> | null;
  return value !== null && typeof value === 'object' && typeof value.id === 'string' && value.id !== '' && typeof value.name === 'string';
}

/**
 * Reads a saved library envelope. Anything malformed, hand-edited or older
 * than the reuse window is dropped rather than trusted.
 */
export function parseStoredLibrary(
  raw: string,
  now: number = Date.now(),
  maxAgeMs: number = MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS,
): MusicLibraryResponse | null {
  let parsed: Partial<StoredLibrary> | null;
  try {
    parsed = JSON.parse(raw) as Partial<StoredLibrary> | null;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed.savedAt !== 'number' || !Number.isFinite(parsed.savedAt)) return null;
  const age = now - parsed.savedAt;
  if (age < 0 || age > maxAgeMs) return null;
  const data = parsed.data;
  if (!data || !Array.isArray(data.playlists) || !Array.isArray(data.artists) || !Array.isArray(data.players)) return null;
  return {
    playlists: data.playlists.filter(isStoredLibraryItem),
    artists: data.artists.filter(isStoredLibraryItem),
    players: data.players.filter(isStoredPlayerRef),
  };
}

/** The last library this exact request returned, for an offline reload. */
export function readStoredLibrary(key: string): MusicLibraryResponse | null {
  try {
    const raw = window.localStorage.getItem(MUSIC_LIBRARY_STORAGE_PREFIX + key);
    return raw === null ? null : parseStoredLibrary(raw);
  } catch {
    return null;
  }
}

export function writeStoredLibrary(key: string, data: MusicLibraryResponse): void {
  try {
    const envelope: StoredLibrary = { savedAt: Date.now(), data };
    window.localStorage.setItem(MUSIC_LIBRARY_STORAGE_PREFIX + key, JSON.stringify(envelope));
  } catch {
    // A private browser keeps the library for this page visit only.
  }
}

/** The server's own messages, kept as constants so the page can explain them. */
const MUSIC_ERROR_GUIDANCE: { readonly match: string; readonly message: string }[] = [
  { match: 'music is not configured', message: 'Music is switched off for this household. An adult has to point FamOS at Music Assistant.' },
  { match: 'music service unavailable', message: 'Music Assistant is not answering. Check that the server is running, then try again.' },
  { match: 'music assistant unreachable', message: 'FamOS could not reach Music Assistant. Check that the server is running, then try again.' },
  { match: 'no music player is configured', message: 'No speaker has been approved for music yet. Add the living-room player to the allowlist.' },
  { match: 'that music player is not available', message: 'That speaker is not one of the household players, so it was not selected.' },
  { match: 'music is not available for this session', message: 'This device is not allowed to control the household speakers.' },
  { match: 'request must come from the app', message: 'The music request was not accepted. Reload FamOS and try again.' },
  { match: 'uri must name a library playlist or artist', message: 'That item is not a library playlist or artist, so it cannot be played.' },
  { match: 'volume must be between 0 and 100', message: 'Volume has to stay between 0 and 100.' },
  { match: 'action must be play, pause, next or previous', message: 'That playback action is not available.' },
  { match: 'session expired', message: 'Your session expired. Sign in again to control the speakers.' },
  { match: 'request timed out', message: 'Music Assistant took too long to answer. Try again.' },
];

/**
 * Turns a failed music request into something a family member can act on. The
 * server already strips upstream internals, and anything it does not recognise
 * is passed through rather than dressed up as a guess.
 */
export function musicErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const key = raw.trim().toLowerCase();
  if (!key) return 'Music is unavailable right now.';
  for (const guidance of MUSIC_ERROR_GUIDANCE) {
    if (key.includes(guidance.match)) return guidance.message;
  }
  return raw;
}

/** True when the household has no usable Music Assistant target at all. */
export function musicIsNotConfigured(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return raw.trim().toLowerCase().includes('music is not configured');
}
