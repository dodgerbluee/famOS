// The last library of each speaker server, kept in the browser for an offline reload.
import { musicAlbumListingKey, type MusicLibraryItem, type MusicLibraryResponse, type MusicLibraryTotals, type MusicPlayerRef } from './music.ts';

/**
 * How old a saved library may be and still paint on an offline reload. The
 * collection changes rarely, so a day is generous but not forever.
 */
export const MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** Where the last library for each request is kept between reloads. */
export const MUSIC_LIBRARY_STORAGE_PREFIX = 'famos.music.library.';

function storedLibraryPrefix(familyId: string, connection: string) {
  return `${MUSIC_LIBRARY_STORAGE_PREFIX}v2/${encodeURIComponent(familyId)}/${encodeURIComponent(connection)}/`;
}

export function readStoredMusicConnection(familyId: string): string {
  try { return familyId ? window.localStorage.getItem(storedLibraryPrefix(familyId, '') + 'connection') ?? '' : ''; }
  catch { return ''; }
}

export function writeStoredMusicConnection(familyId: string, connection: string): void {
  try { if (familyId) window.localStorage.setItem(storedLibraryPrefix(familyId, '') + 'connection', connection); }
  catch { /* Offline storage is optional. */ }
}

export function clearStoredAlbumListings(familyId: string, connection: string): void {
  try {
    const storage = window.localStorage;
    const prefix = storedLibraryPrefix(familyId, connection);
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (key?.startsWith(prefix) && musicAlbumListingKey(key.slice(prefix.length))) storage.removeItem(key);
    }
  } catch { /* Offline storage is optional. */ }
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
  // An envelope written by an older build holds no albums and no counts. Those
  // are additions to the library rather than the library itself, so a saved
  // copy without them still paints instead of being thrown away.
  return {
    playlists: data.playlists.filter(isStoredLibraryItem),
    albums: Array.isArray(data.albums) ? data.albums.filter(isStoredLibraryItem) : [],
    artists: data.artists.filter(isStoredLibraryItem),
    players: data.players.filter(isStoredPlayerRef),
    totals: parseStoredTotals(data.totals),
    ...(data.albumsTruncated === true ? { albumsTruncated: true } : {}),
  };
}

/**
 * The saved counts, with anything that is not a whole number left out. A count
 * that is missing or corrupt stays absent, which is how the page tells "the
 * server never counted this" from "this collection is empty".
 */
function parseStoredTotals(value: unknown): MusicLibraryTotals | undefined {
  const totals = value as Partial<MusicLibraryTotals> | null;
  if (totals === null || typeof totals !== 'object') return undefined;
  const stored: MusicLibraryTotals = {};
  for (const kind of ['playlists', 'albums', 'artists'] as const) {
    const total = totals[kind];
    if (typeof total === 'number' && Number.isInteger(total) && total >= 0) stored[kind] = total;
  }
  return Object.keys(stored).length === 0 ? undefined : stored;
}

/** The last library this exact request returned, for an offline reload. */
export function readStoredLibrary(key: string, familyId: string, connection: string): MusicLibraryResponse | null {
  if (!familyId || !connection) return null;
  try {
    const raw = window.localStorage.getItem(storedLibraryPrefix(familyId, connection) + key);
    return raw === null ? null : parseStoredLibrary(raw);
  } catch {
    return null;
  }
}

export function writeStoredLibrary(key: string, data: MusicLibraryResponse, familyId: string, connection: string): void {
  if (!familyId || !connection) return;
  try {
    const envelope: StoredLibrary = { savedAt: Date.now(), data };
    window.localStorage.setItem(storedLibraryPrefix(familyId, connection) + key, JSON.stringify(envelope));
  } catch {
    // A private browser keeps the library for this page visit only.
  }
}

/**
 * The speaker a family member last chose. It only survives if the server still
 * approves it, so a removed speaker falls back to the default one on the next
 * visit instead of sending an id the server would refuse.
 */
const PLAYER_STORAGE_KEY = 'famos.music.player';

export function readStoredPlayer(): string {
  try {
    return window.localStorage.getItem(PLAYER_STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function writeStoredPlayer(playerId: string) {
  try {
    window.localStorage.setItem(PLAYER_STORAGE_KEY, playerId);
  } catch {
    // A private browser keeps the choice for this page visit only.
  }
}
