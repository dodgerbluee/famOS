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

import { musicErrorMessage, musicIsNotConfigured } from './musicErrors.ts';

export const MUSIC_LIBRARY_PATH = '/api/music/library';
export const MUSIC_NOW_PLAYING_PATH = '/api/music/now-playing';
export const MUSIC_PLAY_PATH = '/api/music/play';
export const MUSIC_CONTROL_PATH = '/api/music/control';
export const MUSIC_SEEK_PATH = '/api/music/seek';

/** The collection only changes when someone edits it, so one screen may reuse it briefly. */
export const MUSIC_LIBRARY_CACHE_MS = 60_000;

/** How often the now-playing bar asks the selected speaker what it is doing. */
export const MUSIC_STATUS_POLL_MS = 5_000;

/** Keystrokes are collected for this long before the library is searched again. */
export const MUSIC_SEARCH_DEBOUNCE_MS = 350;

/** The server refuses a longer search, so the input stops here instead. */
export const MUSIC_SEARCH_MAX_CHARS = 100;

/**
 * The browse listing asks for this many items of each kind per request - the
 * server's own default - and the two arrows under the grid walk the rest with
 * `offset`, so a library larger than one page stays reachable without search.
 */
export const MUSIC_PAGE_SIZE = 24;

/** Keep at least two rows; resize covers rather than clipping a row or scrolling. */
export function musicGridFit(height: number, cover: number, caption: number, gap: number) {
  const rows = Math.floor((height + gap) / (cover + caption + gap));
  if (rows >= 2) return { rows, coverCap: null };
  return { rows: 2, coverCap: Math.max(1, Math.floor((height - gap) / 2 - caption)) };
}

/** Only a poll started after the command was accepted can confirm the change. */
export function musicSliderConfirmed(value: number, acceptedAt: number, observed: number | null, observedAt: number, tolerance = 0, previous: number | null = null) {
  if (observed === null || observedAt <= acceptedAt) return false;
  if (observed === value) return true;
  // A playing clock can advance past the seek target before the next poll,
  // but a short seek is too close to the old clock to confirm approximately.
  return observed > value && observed - value <= tolerance &&
    previous !== null && observed !== previous && Math.abs(value - previous) > tolerance;
}

/**
 * Favorites are fetched in their own request at the server's maximum page, so
 * a starred playlist, album or artist outside the first browse page still lands
 * in the Favorites section.
 */
export const MUSIC_FAVORITES_LIMIT = 200;

/**
 * A keyboard nudge posts one volume command once the slider has been still
 * this long; a drag posts it the moment the finger lifts.
 */
export const MUSIC_VOLUME_COMMIT_MS = 400;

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
export type MusicPlaybackAction = 'play' | 'pause' | 'stop' | 'next' | 'previous';

export interface MusicLibraryItem {
  uri: string;
  name: string;
  favorite: boolean;
  artwork: string;
  hidden?: boolean;
  customCover?: boolean;
  originalArtwork?: string;
  /**
   * Only albums carry these, and only when Music Assistant has them: the
   * server leaves both out rather than sending a blank, which is what lets an
   * album card print "1959 · Miles Davis" and leave the line out entirely when
   * neither is known.
   */
  year?: number;
  artists?: string[];
}

/** One speaker this session may select. The server builds this list from its allowlist. */
export interface MusicPlayerRef {
  id: string;
  name: string;
  default: boolean;
  available: boolean;
}

/**
 * How many items each listing holds in all, counted by the server. The page on
 * screen is only the first slice of a collection, so a section header and the
 * line under it quote these rather than the number of cards that happen to be
 * painted. A count that never arrived is left out entirely.
 */
export interface MusicLibraryTotals {
  playlists?: number;
  albums?: number;
  artists?: number;
}

export interface MusicLibraryResponse {
  playlists: MusicLibraryItem[];
  albums: MusicLibraryItem[];
  artists: MusicLibraryItem[];
  players: MusicPlayerRef[];
  totals?: MusicLibraryTotals;
  albumServerId?: string;
  albumsTruncated?: boolean;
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
  queueItemId?: string;
  /**
   * Whole seconds of the track the queue is on, which is what a progress bar
   * needs. Both stay zero while nothing is loaded, so a bar can tell "just
   * started" from "nothing playing" without guessing.
   */
  elapsed: number;
  duration: number;
}

export interface MusicCommandResponse {
  status: string;
  playerId: string;
  action?: string;
  uri?: string;
  volume?: number;
}

export interface MusicLibraryQuery {
  section?: MusicSectionId | 'players';
  search?: string;
  favorites?: boolean;
  manageAlbums?: boolean;
  hiddenAlbums?: boolean;
  /** Also the hidden playlists, for the person who chooses them. */
  managePlaylists?: boolean;
  shuffleSeed?: string;
  limit?: number;
  offset?: number;
  /**
   * The order to ask the server for. An empty value sends nothing at all,
   * which leaves the listing in the order Music Assistant keeps it in rather
   * than asking for a column nobody chose.
   */
  sort?: MusicSort | '';
}

/**
 * Builds one library request. An unset parameter is left out entirely rather
 * than sent empty, which is what the server's own defaults expect.
 */
export function musicLibraryPath(query: MusicLibraryQuery = {}): string {
  const params = new URLSearchParams();
  if (query.section) params.set('section', query.section);
  const search = (query.search ?? '').trim();
  if (search) params.set('search', search);
  if (query.favorites !== undefined) params.set('favorites', String(query.favorites));
  if (query.manageAlbums) params.set('manageAlbums', 'true');
  if (query.hiddenAlbums) params.set('hiddenAlbums', 'true');
  if (query.managePlaylists) params.set('managePlaylists', 'true');
  if (query.shuffleSeed) params.set('shuffleSeed', query.shuffleSeed);
  if (query.limit !== undefined) params.set('limit', String(query.limit));
  if (query.offset !== undefined) params.set('offset', String(query.offset));
  if (query.sort) params.set('sort', query.sort);
  const encoded = params.toString();
  return encoded ? `${MUSIC_LIBRARY_PATH}?${encoded}` : MUSIC_LIBRARY_PATH;
}

export function musicAlbumOverridePath(uri: string): string | null {
  const match = /^library:\/\/album\/([A-Za-z0-9][A-Za-z0-9._~-]{0,127})$/.exec(uri);
  return match ? `/api/music/albums/${encodeURIComponent(match[1])}` : null;
}

export function musicPlaylistPath(uri: string): string | null {
  const match = /^library:\/\/playlist\/([A-Za-z0-9][A-Za-z0-9._~-]{0,127})$/.exec(uri);
  return match ? `/api/music/playlists/${encodeURIComponent(match[1])}` : null;
}

export function musicAlbumListingKey(key: string): boolean {
  return key.startsWith(`${MUSIC_LIBRARY_PATH}?section=albums&`) || key === `${MUSIC_LIBRARY_PATH}?section=albums` ||
    key.startsWith(`${MUSIC_LIBRARY_PATH}?section=favorites&`) || key === `${MUSIC_LIBRARY_PATH}?section=favorites`;
}

/** The listings that a hidden playlist has to leave. */
export function musicPlaylistListingKey(key: string): boolean {
  return /^\/api\/music\/library\?section=(playlists|favorites)(&|$)/.test(key) && !key.includes('managePlaylists');
}

export function musicNowPlayingPath(playerId: string): string {
  return `${MUSIC_NOW_PLAYING_PATH}?player=${encodeURIComponent(playerId)}`;
}

/** The speakers this family may use. */
export const MUSIC_SPEAKERS_PATH = musicLibraryPath({ section: 'players' });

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

/**
 * Favorites from all three listings, once each. Their order is the one the
 * server answered with, deliberately left alone: the Sort control asks the
 * upstream for it, so re-sorting the merged list here would quietly undo
 * whatever the family member just chose, and a random order would arrive
 * alphabetized.
 */
export function musicFavorites(items: MusicLibraryItem[]): MusicLibraryItem[] {
  const seen = new Set<string>();
  const favorites: MusicLibraryItem[] = [];
  for (const item of items) {
    if (!item.favorite || !item.uri || seen.has(item.uri)) continue;
    seen.add(item.uri);
    favorites.push(item);
  }
  return favorites;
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
  const favorites = input.favorites
    ? musicFavorites([...input.favorites.playlists, ...(input.favorites.albums ?? []), ...input.favorites.artists])
    : [];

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
    albums: input.library?.albums ?? [],
    artists: input.library?.artists ?? [],
    // The counts ride along with the listings that carry them: the browse
    // totals size the three collection tabs, the starred ones size Favorites.
    totals: input.library?.totals ?? {},
    favoritesTotals: input.favorites?.totals ?? {},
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
  albums: MusicLibraryItem[];
  artists: MusicLibraryItem[];
  /** How many items each listing holds in all, from the browse request; a count that never arrived is missing. */
  totals: MusicLibraryTotals;
  /** The same counts for the starred listing, which is what sizes the Favorites tab. */
  favoritesTotals: MusicLibraryTotals;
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
 * The four library views the page switches between: favorites first, then the
 * three collections.
 */
export const MUSIC_SECTIONS = [
  { id: 'favorites', label: 'Favorites' },
  { id: 'playlists', label: 'Playlists' },
  { id: 'albums', label: 'Albums' },
  { id: 'artists', label: 'Artists' },
] as const;

export type MusicSectionId = (typeof MUSIC_SECTIONS)[number]['id'];

/**
 * The orders the page offers. Each name is bound to the parameter the server
 * accepts for it, and the server refuses anything else, so the dropdown cannot
 * ask for a column nobody offered - and the upstream, which takes unknown
 * arguments quietly, never sees a sort it would drop without a word.
 */
export const MUSIC_SORTS = [
  { id: 'title', label: 'Title' },
  { id: 'added', label: 'Recently Added' },
  { id: 'played', label: 'Most Played' },
  { id: 'random', label: 'Random' },
] as const;

export type MusicSort = (typeof MUSIC_SORTS)[number]['id'];

/**
 * How many items the section on screen holds in all, which is what its header
 * quotes. The server counts them, because the cards on screen are only the
 * first slice of a collection: a 64-album library says "64 items" while 50 of
 * them are painted. Favorites are sized by the starred counts rather than the
 * library-wide ones, and a section whose count never arrived - an older Music
 * Assistant, or a count that failed - falls back to the items actually on
 * screen, the only number left that is honest about them.
 *
 * A search takes the same fallback on purpose. The counts are library-wide and
 * the count command has no search argument to carry, so quoting 64 beside
 * three search hits would describe a collection nobody is looking at.
 */
export function musicSectionCount(section: MusicSectionId, view: MusicView, onScreen: number, searching: boolean): number {
  if (searching) return onScreen;
  if (section !== 'favorites') return view.totals[section] ?? onScreen;
  const starred = [view.favoritesTotals.playlists, view.favoritesTotals.albums, view.favoritesTotals.artists];
  const known = starred.filter((total): total is number => typeof total === 'number');
  return known.length === starred.length ? known.reduce((sum, total) => sum + total, 0) : onScreen;
}

/** A count read out in words, singular when there is one item to read about. */
export function musicCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

/**
 * The line under a listing: which slice of the collection is on screen. The
 * page number is where that slice starts, so the second page of a 96-item
 * collection reads 51-100 rather than 1-50 again. A search is left out on
 * purpose - the counts are library-wide, and the count command has no search
 * argument to carry, so "of 96" beside three search hits would quote a number
 * that has nothing to do with what is showing.
 */
export function musicShowingRange(
  section: MusicSectionId,
  view: MusicView,
  items: MusicLibraryItem[],
  searching: boolean,
  page: number,
  limit: number,
): string {
  if (searching || items.length === 0) return '';
  const total = musicSectionCount(section, view, items.length, false);
  const shown = page * limit + items.length;
  if (section === 'albums' && view.totals.albums === undefined) return `Showing ${page * limit + 1}-${shown}`;
  if (page === 0 && shown >= total) return `All ${musicCountLabel(total)} shown`;
  if (shown > total) return `Showing ${page * limit + 1}-${shown}`;
  return `Showing ${page * limit + 1}-${shown} of ${total}`;
}

/**
 * The second line of a card. An album has a release year and credited artists
 * to show, which is what tells two albums apart once their covers look alike;
 * a starred item says so; a playlist or artist with neither shows only its
 * name, because a line of filler under every cover tells a family member
 * nothing.
 */
export function musicCardSubtitle(item: MusicLibraryItem): string {
  const credits = (item.artists ?? []).filter((name) => name.trim() !== '').join(', ');
  const year = typeof item.year === 'number' && item.year > 0 ? String(item.year) : '';
  if (year && credits) return `${year} · ${credits}`;
  return year || credits || (item.favorite ? 'Family favorite' : '');
}

/**
 * How far along the track on screen is, as a share of its length. The server
 * already pulls a clock that has run past the end back to it, so this only has
 * to divide - and a track with no length leaves the bar empty rather than
 * filling it on the strength of a clock that has nowhere to go.
 */
export function musicProgressPercent(elapsed: number, duration: number): number {
  if (!(duration > 0) || !(elapsed > 0)) return 0;
  const percent = (elapsed / duration) * 100;
  return percent > 100 ? 100 : percent;
}

/**
 * A length of time as the player bar prints it: 3:56, and 1:04:08 for the odd
 * piece that runs past an hour.
 */
export function musicTimeLabel(seconds: number): string {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remainder = whole % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(remainder)}` : `${minutes}:${pad(remainder)}`;
}

export interface MusicNowPlayingLines {
  title: string;
  subtitle: string;
}

/**
 * The player bar's two lines: what the speaker is on, and who is on it. Both
 * read only the filtered payload, so a stale speaker's track never appears
 * against the newly selected one. An artist the upstream never filled in falls
 * back to the speaker's own name, which is still something a family member
 * recognizes, and an idle speaker gets one honest line rather than two blanks.
 */
export function musicNowPlayingLines(view: MusicView): MusicNowPlayingLines {
  const now = view.nowPlaying;
  const speaker = view.selectedPlayerName || 'your speaker';
  if (now?.track) return { title: now.track, subtitle: now.artist || `On ${speaker}` };
  if (view.playing) return { title: 'Unknown track', subtitle: now?.artist || `Playing on ${speaker}` };
  return { title: 'Nothing is playing', subtitle: `Idle on ${speaker}` };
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

/**
 * Whether the page after this one can hold anything for the section on screen.
 *
 * Paging is shared between the three collections on purpose: one library
 * request carries one `offset`, and the server answers playlists, albums and
 * artists with it. That only matters for the control that offers the next page,
 * because the tab being read is the one that would come back empty - a page
 * full of albums can still hold no playlists at all, and an empty grid is not
 * something a family member can page past. So the section on screen is the one
 * asked, and its own count is what decides.
 *
 * The count answers exactly when it arrived: 64 albums on a 50-item page have a
 * second page and nothing after it. When no count arrived - a search, which the
 * count command cannot answer, or an older Music Assistant - the only evidence
 * left is that this page came back full, which is the guess the listing has
 * always made in that case.
 */
export function musicHasNextPage(
  section: MusicSectionId,
  view: MusicView,
  filled: number,
  page: number,
  limit: number,
  searching: boolean,
): boolean {
  if (limit <= 0 || page < 0) return false;
  const total = searching || section === 'favorites' ? null : view.totals[section] ?? null;
  if (total === null) return filled >= limit;
  return (page + 1) * limit < total;
}
