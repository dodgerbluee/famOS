import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  MUSIC_CONTROL_PATH,
  MUSIC_FAVORITES_LIMIT,
  MUSIC_LIBRARY_CACHE_MS,
  MUSIC_PAGE_SIZE,
  MUSIC_LIBRARY_PATH,
  MUSIC_NOW_PLAYING_PATH,
  MUSIC_PLAY_PATH,
  MUSIC_SEARCH_DEBOUNCE_MS,
  MUSIC_SEARCH_MAX_CHARS,
  MUSIC_SECTIONS,
  MUSIC_SORTS,
  MUSIC_STATUS_POLL_MS,
  MUSIC_TOUCH_TARGET_CLASS,
  MUSIC_TOUCH_TARGET_PX,
  MUSIC_VOLUME_COMMIT_MS,
  MUSIC_VOLUME_MAX,
  MUSIC_VOLUME_MIN,
  clampMusicVolume,
  musicActionBody,
  musicAlbumListingKey,
  musicAlbumOverridePath,
  musicCardSubtitle,
  musicCountLabel,
  musicControlsDisabled,
  musicErrorPanel,
  musicFavorites,
  musicHasNextPage,
  musicGridFit,
  musicSliderConfirmed,
  musicIsPlaying,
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
  selectMusicPlayerId,
} from '../src/api/music.ts';
import { MUSIC_LIBRARY_STORAGE_PREFIX, MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS, parseStoredLibrary, readStoredLibrary, writeStoredLibrary } from '../src/api/musicStorage.ts';
import { musicErrorMessage, musicIsNotConfigured } from '../src/api/musicErrors.ts';

// The same speaker ids the server's own tests use: the living room is always
// first and always implied, the kitchen is an approved alternative, and the
// patio is listed but asleep.
const PLAYERS = [
  { id: 'player-living-room', name: 'Living room', default: true, available: true },
  { id: 'player-kitchen', name: 'Kitchen', default: false, available: true },
  { id: 'player-patio', name: 'Patio', default: false, available: false },
];

const LIBRARY = {
  playlists: [
    { uri: 'library://playlist/playlist-family-favourites', name: 'Family favourites', favorite: true, artwork: 'https://music-assistant.local:8095/thumb/p1.jpg' },
    { uri: 'library://playlist/playlist-dinner-jazz', name: 'Dinner jazz', favorite: false, artwork: '' },
  ],
  // Albums carry the two things that give a card its second line, and only
  // when Music Assistant has them: the second one has neither, which is how a
  // partially tagged collection arrives.
  albums: [
    { uri: 'library://album/album-she-hangs-brightly', name: 'She Hangs Brightly', favorite: true, artwork: '', year: 2009, artists: ['Hania Rani'] },
    { uri: 'library://album/album-untitled-sessions', name: 'Untitled sessions', favorite: false, artwork: '' },
  ],
  artists: [
    { uri: 'library://artist/artist-ambient-shapes', name: 'Ambient shapes', favorite: true, artwork: '' },
    { uri: 'library://artist/artist-unknown-noise', name: 'Unknown noise', favorite: false, artwork: '' },
  ],
  players: PLAYERS,
  // The counts are what the collection holds in all, not what one page carried:
  // this listing is two albums out of sixty-four.
  totals: { playlists: 17, albums: 64, artists: 55 },
};

const NOW_PLAYING = {
  playerId: 'player-living-room',
  playerName: 'Living room',
  track: 'Bellitane',
  artist: 'Hania Rani',
  artwork: 'https://music-assistant.local:8095/thumb/t1.jpg',
  state: 'playing',
  volume: 42,
  available: true,
  // The queue's own clock, in whole seconds: 1:24 of 3:56.
  elapsed: 84,
  duration: 236,
};

function viewFor(overrides = {}) {
  return musicView({
    online: true,
    configured: true,
    library: LIBRARY,
    favorites: LIBRARY,
    nowPlaying: NOW_PLAYING,
    preferredPlayer: '',
    canControl: true,
    ...overrides,
  });
}

function sourceOf(path) {
  return readFileSync(new URL(path, import.meta.url), 'utf8');
}

function musicPageSource() {
  return ['../src/pages/Music.tsx', '../src/components/music/MusicParts.tsx', '../src/hooks/useMusicSlider.ts'].map(sourceOf).join('\n');
}
const styles = () => sourceOf('../src/index.css').matchAll(/@import "\.\/(styles\/[^"]+)"/g).map(([, file]) => sourceOf(`../src/${file}`)).toArray().join('\n');

test('library and now-playing requests only ever name a server route', () => {
  assert.equal(MUSIC_LIBRARY_PATH, '/api/music/library');
  assert.equal(MUSIC_NOW_PLAYING_PATH, '/api/music/now-playing');
  assert.equal(MUSIC_PLAY_PATH, '/api/music/play');
  assert.equal(MUSIC_CONTROL_PATH, '/api/music/control');
  assert.equal(musicLibraryPath(), MUSIC_LIBRARY_PATH);
  assert.equal(musicLibraryPath({ search: '  dinner jazz  ' }), '/api/music/library?search=dinner+jazz');
  assert.equal(musicLibraryPath({ favorites: true, limit: 50, offset: 0 }), '/api/music/library?favorites=true&limit=50&offset=0');
  assert.equal(musicNowPlayingPath('player-living-room'), '/api/music/now-playing?player=player-living-room');
});

test('a command body carries exactly the fields the server will accept', () => {
  const play = musicPlayBody('player-kitchen', 'library://playlist/playlist-family-favourites');
  assert.deepEqual(play, { uri: 'library://playlist/playlist-family-favourites', player: 'player-kitchen' });
  assert.deepEqual(Object.keys(musicActionBody('player-living-room', 'previous')), ['action', 'player']);
  assert.deepEqual(musicActionBody('player-living-room', 'next'), { action: 'next', player: 'player-living-room' });
  assert.deepEqual(musicVolumeBody('player-living-room', 35), { volume: 35, player: 'player-living-room' });
  // The server rejects a body with an unknown field, so a command can never
  // smuggle an upstream-only argument through.
  assert.deepEqual(Object.keys(play).sort(), ['player', 'uri']);
});

test('album management names only canonical library albums and refreshes Albums and Favorites', () => {
  assert.equal(musicAlbumOverridePath('library://album/123'), '/api/music/albums/123');
  for (const uri of ['library://playlist/123', 'library://album/1/2', 'library://album/1?query=1', 'https://example.net/album/123']) {
    assert.equal(musicAlbumOverridePath(uri), null);
  }
  const manage = musicLibraryPath({ section: 'albums', manageAlbums: true, hiddenAlbums: true, search: 'Kind of Blue' });
  const query = new URL(manage, 'https://example.net').searchParams;
  assert.equal(query.get('manageAlbums'), 'true');
  assert.equal(query.get('hiddenAlbums'), 'true');
  assert.equal(musicAlbumListingKey(manage), true);
  assert.equal(musicAlbumListingKey(musicLibraryPath({ section: 'favorites' })), true);
  assert.equal(musicAlbumListingKey(musicLibraryPath({ section: 'players' })), false);
});

test('volume stays inside the range the server accepts', () => {
  assert.deepEqual([MUSIC_VOLUME_MIN, MUSIC_VOLUME_MAX], [0, 100]);
  assert.equal(clampMusicVolume(42.4), 42);
  assert.equal(clampMusicVolume(140), MUSIC_VOLUME_MAX);
  assert.equal(clampMusicVolume(-12), MUSIC_VOLUME_MIN);
  assert.equal(clampMusicVolume(Number.NaN), MUSIC_VOLUME_MIN);
  assert.equal(clampMusicVolume(Number.POSITIVE_INFINITY), MUSIC_VOLUME_MIN);
  assert.equal(musicVolumeBody('player-kitchen', 140).volume, MUSIC_VOLUME_MAX);
  // The browser half of the volume scale: a whole-number percentage in and out,
  // because that is what the slider and the readout speak. Music Assistant's
  // own volume_set takes the same whole percent, so the server forwards it
  // unchanged - docs/music-assistant.md says so, and the server's
  // TestMusicVolumeScaleMatchesMusicAssistant pins it.
  assert.equal(musicVolumeBody('player-living-room', 42).volume, 42);
  assert.equal(NOW_PLAYING.volume, 42);
  assert.match(sourceOf('../../docs/music-assistant.md'), /takes the same whole number between 0 and 100/);
});

test('the living room speaker is the default and an unapproved pick is dropped', () => {
  assert.equal(selectMusicPlayerId(PLAYERS, ''), 'player-living-room');
  assert.equal(selectMusicPlayerId(PLAYERS, 'player-kitchen'), 'player-kitchen');
  assert.equal(selectMusicPlayerId(PLAYERS, 'player-bedroom'), 'player-living-room');
  assert.equal(selectMusicPlayerId([], 'player-living-room'), '');
  const view = viewFor({ preferredPlayer: 'player-kitchen' });
  assert.equal(view.selectedPlayer, 'player-kitchen');
  assert.equal(view.selectedPlayerName, 'Kitchen');
  assert.equal(viewFor({ preferredPlayer: 'player-patio' }).selectedPlayer, 'player-patio');
});

test('family favorites gather starred playlists, albums and artists once each', () => {
  const favorites = musicFavorites([...LIBRARY.playlists, ...LIBRARY.albums, ...LIBRARY.artists]);
  // The order the server answered with is kept as it arrived. The Sort control
  // asks the upstream for that order, so re-sorting the merged list here would
  // quietly undo whatever the family member just chose - and a random order
  // would arrive alphabetized.
  assert.deepEqual(favorites.map((item) => item.name), ['Family favourites', 'She Hangs Brightly', 'Ambient shapes']);
  const doubled = musicFavorites([...LIBRARY.playlists, ...LIBRARY.playlists, ...LIBRARY.albums, ...LIBRARY.artists]);
  assert.equal(doubled.length, favorites.length);
  assert.deepEqual(musicFavorites([]), []);
  assert.equal(viewFor().favorites.length, 3);
});

test('favorites come from the server listing, not from the first browse page', () => {
  // A household library larger than one page: the truncated browse response
  // never carried the starred items, so deriving favorites from it would show
  // an empty Family favorites section. The server's favorites=true response
  // did carry them.
  const truncatedBrowse = {
    playlists: Array.from({ length: MUSIC_PAGE_SIZE }, (_, i) => ({
      uri: `library://playlist/playlist-${i}`,
      name: `Playlist ${i}`,
      favorite: false,
      artwork: '',
    })),
    artists: [],
    players: PLAYERS,
  };
  const starredOutsidePage = {
    playlists: [{ uri: 'library://playlist/playlist-zzz', name: 'Zzz bedtime', favorite: true, artwork: '' }],
    albums: [{ uri: 'library://album/album-late', name: 'Late night', favorite: true, artwork: '' }],
    artists: [{ uri: 'library://artist/artist-quiet', name: 'Quiet hours', favorite: true, artwork: '' }],
    players: PLAYERS,
  };

  const view = viewFor({ library: truncatedBrowse, favorites: starredOutsidePage });
  assert.deepEqual(view.favorites.map((item) => item.name), ['Zzz bedtime', 'Late night', 'Quiet hours']);
  // The browse sections still show exactly the page the server returned.
  assert.equal(view.playlists.length, MUSIC_PAGE_SIZE);

  // The page asks for favorites the way the server filters them, at its own
  // maximum page rather than the truncated browse page.
  assert.equal(
    musicLibraryPath({ favorites: true, limit: MUSIC_FAVORITES_LIMIT }),
    '/api/music/library?favorites=true&limit=200',
  );
  assert.ok(MUSIC_FAVORITES_LIMIT > MUSIC_PAGE_SIZE);

  // Only that request names `favorite` - the argument Music Assistant 2.10
  // actually reads, verified against the household's own server. A plain browse
  // leaves it out, so the upstream default is never overridden, and the
  // server's fake upstream filters on the flag - which is what makes the
  // difference between 'starred items only' and 'whatever the first page held'
  // observable rather than assumed.
  assert.equal(musicLibraryPath({ limit: MUSIC_PAGE_SIZE }), `/api/music/library?limit=${MUSIC_PAGE_SIZE}`);
  assert.doesNotMatch(musicLibraryPath({ limit: MUSIC_PAGE_SIZE }), /favorites/);
  assert.match(
    sourceOf('../../docs/music-assistant.md'),
    /Only the\s+favorites request sends `favorite`/,
  );

  // Without the favorites listing there is nothing to show, even when the
  // browse page happens to carry a favorite flag.
  const noFavoritesQuery = viewFor({ favorites: null });
  assert.deepEqual(noFavoritesQuery.favorites, []);
});

test('a failed favorites request reads as an error, not as an empty section', () => {
  // The favorites listing is its own request, separate from the browse page.
  // When only it fails, an empty Family favorites section tells the household
  // 'nothing is marked favorite yet' even though starred items exist: the
  // section cannot know the difference, so the view has to say so.
  const failed = viewFor({ favorites: null, favoritesError: new Error('music service unavailable') });
  assert.deepEqual(failed.favorites, []);
  assert.match(failed.favoritesError, /not answering/i);

  // A failure with a listing already on screen stays quiet. What is shown is
  // still real, and a second warning under a full section would be noise.
  const cached = viewFor({ favoritesError: new Error('music service unavailable') });
  assert.equal(cached.favoritesError, '');
  assert.ok(cached.favorites.length > 0);

  // No request, no message: an absent failure never becomes a warning.
  assert.equal(viewFor({ favorites: null }).favoritesError, '');
  assert.equal(viewFor().favoritesError, '');

  // The page renders that message instead of letting the empty section speak
  // for itself, and takes it from the favorites request rather than the browse
  // one, so a browse failure cannot silence it and vice versa.
  const page = musicPageSource();
  assert.match(page, /favoritesError: section === 'favorites' \? library\.error : null/);
  assert.match(page, /view\.favoritesError \|\| musicErrorMessage\(library\.error\)/);
});

test('the now-playing bar follows the selected speaker, never a stale one', () => {
  const livingRoom = viewFor();
  assert.equal(livingRoom.playing, true);
  assert.equal(livingRoom.volume, 42);
  assert.equal(musicIsPlaying(NOW_PLAYING.state), true);

  // The payload was fetched for the living room; the kitchen is selected now,
  // so it must not claim the living room's track or its volume.
  const kitchen = viewFor({ preferredPlayer: 'player-kitchen' });
  assert.equal(kitchen.playing, false);
  assert.equal(kitchen.volume, null);
  assert.equal(kitchen.controlsEnabled, true);

  const asleep = viewFor({ preferredPlayer: 'player-patio' });
  assert.equal(asleep.playerAvailable, false);
  assert.equal(asleep.controlsEnabled, false);

  const noSpeaker = viewFor({ library: { ...LIBRARY, players: [] }, favorites: null, nowPlaying: null });
  assert.equal(noSpeaker.selectedPlayer, '');
  assert.equal(noSpeaker.controlsEnabled, false);
});

test('the rendered now-playing bar never shows a stale speaker track', () => {
  // The acceptance line 'the living room's track is not shown against it' is
  // about what the bar renders, not just the derived flags. The bar prints the
  // track over the artist, so both lines are checked.
  assert.deepEqual(musicNowPlayingLines(viewFor()), { title: 'Bellitane', subtitle: 'Hania Rani' });

  const kitchen = viewFor({ preferredPlayer: 'player-kitchen' });
  assert.equal(kitchen.nowPlaying, null);
  const idle = musicNowPlayingLines(kitchen);
  assert.doesNotMatch(`${idle.title} ${idle.subtitle}`, /Bellitane|Hania Rani/);
  assert.deepEqual(idle, { title: 'Nothing is playing', subtitle: 'Idle on Kitchen' });

  // A playing queue with no track name still reads as playing, and an item
  // with no artist falls back to the speaker rather than an empty second line.
  assert.deepEqual(musicNowPlayingLines(viewFor({ nowPlaying: { ...NOW_PLAYING, track: '', artist: '' } })), {
    title: 'Unknown track',
    subtitle: 'Playing on Living room',
  });
  assert.equal(musicNowPlayingLines(viewFor({ nowPlaying: { ...NOW_PLAYING, artist: '' } })).subtitle, 'On Living room');
  assert.equal(
    musicNowPlayingLines(viewFor({ library: { ...LIBRARY, players: [] }, favorites: null, nowPlaying: null })).subtitle,
    'Idle on your speaker',
  );
});

test('an unknown volume reads as unknown, never as silence', () => {
  // The server omits volume_level when the speaker never reported one.
  const unknown = viewFor({ nowPlaying: { ...NOW_PLAYING, volume: null } });
  assert.equal(unknown.volume, null);
  assert.equal(musicVolumeReadout(unknown, null), '—');
  assert.equal(musicVolumeSliderValue(unknown, null), MUSIC_VOLUME_MIN);

  // No status payload at all is still unknown, not muted.
  const noStatus = viewFor({ preferredPlayer: 'player-kitchen' });
  assert.equal(musicVolumeReadout(noStatus, null), '—');

  // A known level reads as a percentage, and a draft takes over immediately.
  const living = viewFor();
  assert.equal(musicVolumeReadout(living, null), '42%');
  assert.equal(musicVolumeReadout(living, 17), '17%');
  assert.equal(musicVolumeSliderValue(living, 17), 17);
  // A keyboard nudge commits once, after the keys go quiet - not per keypress.
  assert.ok(MUSIC_VOLUME_COMMIT_MS > MUSIC_SEARCH_DEBOUNCE_MS);
});

test('controls are disabled offline, unconfigured, or mid-command', () => {
  assert.equal(viewFor().controlsEnabled, true);
  assert.equal(viewFor({ online: false }).controlsEnabled, false);
  assert.equal(viewFor({ online: false }).offline, true);
  assert.equal(viewFor({ configured: false }).controlsEnabled, false);
  assert.equal(viewFor({ library: null, favorites: null, nowPlaying: null }).controlsEnabled, false);

  // The page's own disabled rule, including the in-flight case it adds on top
  // of the view.
  assert.equal(musicControlsDisabled(viewFor(), ''), false);
  assert.equal(musicControlsDisabled(viewFor(), 'volume'), true);
  assert.equal(musicControlsDisabled(viewFor({ online: false }), ''), true);

  const page = musicPageSource();
  assert.match(page, /musicControlsDisabled\(view, busyKey\)/);
  assert.match(page, /disabled=\{controlsDisabled\}/);
  assert.match(page, /disabled=\{disabled \|\| starting\}/);
  // Keyboard volume posts one command per interaction, not per keypress.
  assert.match(page, /MUSIC_VOLUME_COMMIT_MS/);
  assert.doesNotMatch(page, /onKeyUp=\{commitVolume\}/);
});

test('a session without music.control browses read-only', () => {
  // The permission only removes writes. The library, the favorites, and the
  // now-playing card still render, so a kid can see what the house is listening
  // to and an adult can decide when that changes.
  const readOnly = viewFor({ canControl: false });
  assert.equal(readOnly.controlsEnabled, false);
  assert.equal(musicControlsDisabled(readOnly, ''), true);
  assert.equal(readOnly.offline, false);
  assert.equal(readOnly.playlists.length, LIBRARY.playlists.length);
  assert.equal(readOnly.favorites.length, 3);
  assert.equal(readOnly.nowPlaying.track, NOW_PLAYING.track);
  assert.equal(readOnly.volume, 42);
});

test('a failed load only replaces the library when nothing is cached', () => {
  // Offline reload: the fetch failed but the saved library is on screen, so
  // the page shows an inline notice instead of the 'unavailable' panel.
  assert.equal(musicErrorPanel(new Error('music assistant unreachable'), LIBRARY), null);
  assert.equal(musicErrorPanel(new Error('music assistant unreachable'), null), 'unavailable');
  assert.equal(musicErrorPanel(new Error('music is not configured'), LIBRARY), 'not-configured');
  assert.equal(musicErrorPanel(null, LIBRARY), null);
  assert.equal(musicErrorPanel(null, null), null);
});

test('a saved library survives a reload while offline', () => {
  const savedAt = 1_765_000_000_000;
  const envelope = JSON.stringify({ savedAt, data: LIBRARY });

  const fresh = parseStoredLibrary(envelope, savedAt + 60_000);
  assert.deepEqual(fresh?.playlists.map((item) => item.name), LIBRARY.playlists.map((item) => item.name));
  assert.deepEqual(fresh?.albums.map((item) => item.name), LIBRARY.albums.map((item) => item.name));
  assert.deepEqual(fresh?.players, PLAYERS);
  // The counts survive too, because a section header that quotes "64 items"
  // while offline has to keep quoting the same number it quoted online.
  assert.deepEqual(fresh?.totals, LIBRARY.totals);

  // Inside the reuse window it paints; past it the save is too old to trust.
  assert.ok(parseStoredLibrary(envelope, savedAt + MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS));
  assert.equal(parseStoredLibrary(envelope, savedAt + MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS + 1), null);
  assert.equal(parseStoredLibrary(envelope, savedAt - 1000), null);

  // Hand-edited or truncated storage is dropped rather than trusted.
  assert.equal(parseStoredLibrary('not json', savedAt), null);
  assert.equal(parseStoredLibrary('null', savedAt), null);
  assert.equal(parseStoredLibrary(JSON.stringify({ data: LIBRARY }), savedAt), null);
  assert.equal(parseStoredLibrary(JSON.stringify({ savedAt: 'yesterday', data: LIBRARY }), savedAt), null);
  assert.equal(parseStoredLibrary(JSON.stringify({ savedAt, data: { playlists: [] } }), savedAt), null);
  assert.equal(
    parseStoredLibrary(JSON.stringify({ savedAt, data: { playlists: [{ name: 'no uri' }], artists: [], players: [] } }), savedAt)
      ?.playlists.length,
    0,
  );
  // An envelope written before albums and counts existed still paints: those
  // are additions to the library rather than the library itself, and throwing
  // the whole save away would leave an offline reload blank.
  const legacy = parseStoredLibrary(
    JSON.stringify({ savedAt, data: { playlists: LIBRARY.playlists, artists: LIBRARY.artists, players: PLAYERS } }),
    savedAt + 1000,
  );
  assert.deepEqual(legacy?.albums, []);
  assert.equal(legacy?.totals, undefined);
  // A hand-edited count that is not a whole number is dropped rather than
  // quoted, so a corrupt save cannot print "64.5 items".
  const corruptCounts = parseStoredLibrary(JSON.stringify({ savedAt, data: { ...LIBRARY, totals: { albums: 'many' } } }), savedAt + 1000);
  assert.equal(corruptCounts?.totals, undefined);
  assert.ok(MUSIC_LIBRARY_STORAGE_PREFIX.startsWith('famos.music.'));
});

test('the saved library round-trips through storage so an offline reload paints before the network', () => {
  // AC13's offline reload is about the browser half: a reload with the network
  // unplugged has to paint the saved collection without waiting on a request
  // that cannot answer. The page reads and writes through these two helpers,
  // so the round trip is exercised here against a stand-in localStorage rather
  // than asserted from source.
  const store = new Map();
  const previousWindow = globalThis.window;
  globalThis.window = {
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
    },
  };
  try {
    const key = musicLibraryPath({ limit: MUSIC_PAGE_SIZE });
    const scope = ['family-1', 'connection.0'];
    assert.equal(readStoredLibrary(key, ...scope), null, 'nothing is stored before the first load');

    writeStoredLibrary(key, LIBRARY, ...scope);
    // The save lands under the exact key the reload will ask for, prefixed so
    // it cannot collide with another FamOS feature's storage.
    assert.equal(store.size, 1);
    const [storedKey] = [...store.keys()];
    assert.equal(storedKey, MUSIC_LIBRARY_STORAGE_PREFIX + 'v2/family-1/connection.0/' + key);
    store.set(MUSIC_LIBRARY_STORAGE_PREFIX + key, store.get(storedKey));
    assert.equal(readStoredLibrary(key, 'family-2', 'connection.0'), null);
    assert.equal(readStoredLibrary(key, 'family-1', 'connection.1'), null);

    // A reload with no network reads back the same listing, and the panel rule
    // then keeps the 'unavailable' screen off because something is on screen.
    const replayed = readStoredLibrary(key, ...scope);
    assert.deepEqual(replayed?.playlists.map((item) => item.name), LIBRARY.playlists.map((item) => item.name));
    assert.deepEqual(replayed?.artists.map((item) => item.name), LIBRARY.artists.map((item) => item.name));
    assert.deepEqual(replayed?.players, PLAYERS);
    // An album's year and credits are what its card's second line is made of,
    // so they have to come back out of storage intact.
    assert.deepEqual(replayed?.albums, LIBRARY.albums);
    assert.deepEqual(replayed?.totals, LIBRARY.totals);
    assert.equal(musicErrorPanel(new Error('music assistant unreachable'), replayed), null);
    assert.equal(musicErrorPanel(new Error('music assistant unreachable'), null), 'unavailable');

    // A saved listing belongs to the request that made it: another search term
    // is another key, so it cannot paint under the wrong term.
    assert.equal(readStoredLibrary(musicLibraryPath({ search: 'dinner jazz', limit: MUSIC_PAGE_SIZE }), ...scope), null);

    // A private browser that refuses to write still loads: the helpers swallow
    // the failure instead of failing the page.
    globalThis.window = {
      localStorage: {
        getItem: () => {
          throw new Error('storage is blocked');
        },
        setItem: () => {
          throw new Error('storage is blocked');
        },
      },
    };
    assert.equal(readStoredLibrary(key, ...scope), null);
    writeStoredLibrary(key, LIBRARY, ...scope);
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
  }
});

test('the page paints the saved library without a render-phase cache write', () => {
  // The other half of the offline reload: where the saved copy enters the
  // page. It is combined where it is used, not pushed into the query cache
  // during render - a render-phase seed mutated an external store on the
  // render path, which is the pattern src/lib/query.ts warns about, and
  // nothing tested it.
  const page = musicPageSource();
  assert.doesNotMatch(page, /seedQueryData/);
  assert.match(page, /persistLibrary[^\n]+\? readStoredLibrary\(libraryKey, familyId, connection\) : null/);
  assert.match(page, /const libraryData = library\.data \?\? storedLibrary;/);
  // A response that actually came off the network is the only thing worth
  // re-saving, so an offline reload cannot keep re-stamping the age of its own
  // snapshot and keep a stale library alive forever.
  assert.match(page, /writeStoredLibrary\(libraryKey, library\.data, familyId, library\.data\.albumServerId\)/);
  assert.doesNotMatch(page, /writeStoredLibrary\(libraryKey, libraryData\)/);
  // Everything downstream reads the fallback: the view, the listing on screen,
  // the paging decision and the panel choice all take libraryData, so the
  // saved copy is what paints rather than a blank page while the request is
  // pending.
  assert.match(page, /\.\.\.libraryData, players: playerData/);
  assert.match(page, /libraryData\?\.\[section\]/);
  assert.match(page, /musicErrorPanel\(library\.error, libraryData\)/);
  assert.match(page, /library\.loading && !libraryData/);
});

test('two rows fit before paging, including on shorter screens', () => {
  assert.deepEqual(musicGridFit(295, 102, 42, 16), { rows: 2, coverCap: 97 });
  assert.deepEqual(musicGridFit(304, 102, 42, 16), { rows: 2, coverCap: null });
  assert.deepEqual(musicGridFit(240, 102, 42, 16), { rows: 2, coverCap: 70 });
  assert.deepEqual(musicGridFit(464, 102, 42, 16), { rows: 3, coverCap: null });
});

test('slider confirmation ignores old polls and values a step behind', () => {
  assert.equal(musicSliderConfirmed(73, 100, 73, 99), false);
  assert.equal(musicSliderConfirmed(73, 100, 59, 101), false);
  assert.equal(musicSliderConfirmed(73, 100, 72, 102), false);
  assert.equal(musicSliderConfirmed(73, 100, 73, 103), true);
  assert.equal(musicSliderConfirmed(110, 100, 113, 103, 5, 84), true);
  assert.equal(musicSliderConfirmed(110, 100, null, 103, 5), false);
});

test('a short seek is not confirmed by a stale clock within tolerance', () => {
  assert.equal(musicSliderConfirmed(100, 100, 96, 103, 5, 96), false);
  assert.equal(musicSliderConfirmed(96, 100, 100, 103, 5, 100), false);
  assert.equal(musicSliderConfirmed(96, 100, 101, 103, 5, 100), false);
  assert.equal(musicSliderConfirmed(100, 100, 100, 103, 5, 96), true);
});

test('paging turns one page at a time and stops at the end of the collection', () => {
  const view = viewFor();
  // 64 albums fit on three 24-item pages. A different section's totals
  // must not influence the active section's arrows.
  assert.equal(musicHasNextPage('albums', view, 24, 0, 24, false), true);
  assert.equal(musicHasNextPage('albums', view, 24, 1, 24, false), true);
  assert.equal(musicHasNextPage('albums', view, 16, 2, 24, false), false);
  assert.equal(musicHasNextPage('playlists', view, 17, 0, 24, false), false);
  assert.equal(musicHasNextPage('artists', view, 24, 0, 24, false), true);

  // A search has no count to quote - the count command takes no search
  // argument - so a page that came back full is the only evidence left.
  assert.equal(musicHasNextPage('albums', view, MUSIC_PAGE_SIZE, 0, MUSIC_PAGE_SIZE, true), true);
  assert.equal(musicHasNextPage('albums', view, MUSIC_PAGE_SIZE, 1, MUSIC_PAGE_SIZE, true), true);
  assert.equal(musicHasNextPage('albums', view, 3, 0, MUSIC_PAGE_SIZE, true), false);

  // A count that never arrived - an older Music Assistant - falls back to the
  // same full-page guess rather than parking the listing on its first page.
  const noTotals = viewFor({ library: { ...LIBRARY, totals: undefined } });
  assert.equal(musicHasNextPage('albums', noTotals, MUSIC_PAGE_SIZE, 0, MUSIC_PAGE_SIZE, false), true);
  assert.equal(musicHasNextPage('albums', noTotals, 12, 0, MUSIC_PAGE_SIZE, false), false);

  // A page number that cannot be asked for is not a page to turn.
  assert.equal(musicHasNextPage('albums', view, MUSIC_PAGE_SIZE, -1, MUSIC_PAGE_SIZE, false), false);
  assert.equal(musicHasNextPage('albums', view, MUSIC_PAGE_SIZE, 0, 0, false), false);

  // The page walks the server's paging contract with offset, which the
  // server's own tests prove it forwards, and sends no offset at all for the
  // first page - the request the server defaults to, and the one an older
  // saved library was cached under.
  const pageSource = musicPageSource();
  assert.match(pageSource, /\.\.\.\(offset > 0 && section !== 'favorites' \? \{ offset \} : \{\}\)/);
  assert.doesNotMatch(pageSource, /offset: MUSIC_PAGE_SIZE \* \(extraPages/);
  // The order is asked for on every page, or the walk drifts: the server pages
  // whatever order it was given, so a page fetched without it arrives in the
  // default one and repeats items the screen has already shown.
  assert.match(pageSource, /sort,/);
  assert.equal(
    musicLibraryPath({ limit: MUSIC_PAGE_SIZE, offset: MUSIC_PAGE_SIZE }),
    `/api/music/library?limit=${MUSIC_PAGE_SIZE}&offset=${MUSIC_PAGE_SIZE}`,
  );
});

test('a page belongs to the tab, term and order it was fetched under', () => {
  const pageSource = musicPageSource();
  assert.match(pageSource, /setSearchQuery\(term\);\s*setPage\(0\)/);
  assert.match(pageSource, /setSection\(entry.id\); setPage\(0\)/);
  assert.match(pageSource, /setSort\(value as MusicSort\); setPage\(0\)/);
  assert.match(pageSource, /new ResizeObserver\(measure\)/);
  assert.match(pageSource, /ref=\{setGridWindow\} className="music-library-page"/);
  assert.match(pageSource, /const canPage = page > 0 \|\| hasNext/);
  assert.match(pageSource, /disabled=\{page === 0 \|\| !online \|\| library\.loading\}/);
  assert.match(pageSource, /disabled=\{!hasNext \|\| !online \|\| library\.loading\}/);
});

test('the Sort control only ever offers the orders the server accepts', () => {
  // The four names are the ones the server maps to a column it will actually
  // order by, and it refuses anything else with a 400. That matters because
  // Music Assistant takes unknown arguments quietly: an order name nobody
  // offered would come back unsorted with no error to show for it.
  assert.deepEqual(MUSIC_SORTS.map((entry) => entry.id), ['title', 'added', 'played', 'random']);
  assert.deepEqual(MUSIC_SORTS.map((entry) => entry.label), ['Title', 'Recently Added', 'Most Played', 'Random']);
  assert.equal(musicLibraryPath({ limit: MUSIC_PAGE_SIZE, sort: 'added' }), `/api/music/library?limit=${MUSIC_PAGE_SIZE}&sort=added`);
  // No choice sends nothing at all, which leaves the listing in the order
  // Music Assistant keeps it in rather than asking for a column nobody chose.
  assert.doesNotMatch(musicLibraryPath({ limit: MUSIC_PAGE_SIZE }), /sort/);
  assert.doesNotMatch(musicLibraryPath({ limit: MUSIC_PAGE_SIZE, sort: '' }), /sort/);

  const page = musicPageSource();
  assert.match(page, /MUSIC_SORTS\.map/);
  assert.match(page, /useState<MusicSort>\('added'\)/);
});

test('a section header quotes the whole collection, not the page on screen', () => {
  const view = viewFor();
  // Sixty-four albums exist; two of them are on this page.
  assert.equal(musicSectionCount('albums', view, 2, false), 64);
  assert.equal(musicSectionCount('playlists', view, 2, false), 17);
  // A search narrows the listing to something the counts say nothing about, so
  // the header quotes its own hits instead of a library-wide total.
  assert.equal(musicSectionCount('albums', view, 3, true), 3);
  // A count that never arrived - an older Music Assistant, or a count that
  // failed - falls back to what is on screen rather than inventing a total.
  assert.equal(musicSectionCount('albums', viewFor({ library: { ...LIBRARY, totals: {} } }), 2, false), 2);
  assert.equal(musicSectionCount('albums', viewFor({ library: null, favorites: null }), 2, false), 2);
  // Favorites are sized by the starred counts, and only when all three of them
  // arrived: one missing count would understate a number the header states.
  assert.equal(musicSectionCount('favorites', view, 3, false), 136);
  assert.equal(musicSectionCount('favorites', viewFor({ favorites: { ...LIBRARY, totals: { playlists: 17, albums: 64 } } }), 3, false), 3);
  assert.equal(musicCountLabel(1), '1 item');
  assert.equal(musicCountLabel(24), '24 items');
});

test('the line under a listing says what is on screen and stays quiet about a search', () => {
  const view = viewFor();
  assert.equal(musicShowingRange('albums', view, LIBRARY.albums, false, 0, MUSIC_PAGE_SIZE), 'Showing 1-2 of 64');
  // Everything that exists is on screen, so there is no slice to name.
  const small = viewFor({ library: { ...LIBRARY, totals: { albums: 2 } } });
  assert.equal(musicShowingRange('albums', small, LIBRARY.albums, false, 0, MUSIC_PAGE_SIZE), 'All 2 items shown');
  // The page number is where the slice starts, so the second page names itself
  // rather than quoting the first page's numbers again - and the last page of a
  // collection says it has arrived, which is what tells a family member that
  // the arrow to the right has nowhere left to go.
  const big = viewFor({ library: { ...LIBRARY, totals: { albums: 120 } } });
  const slice = (count) => Array.from({ length: count }, (_, i) => ({ uri: `library://album/a${i}`, name: `Album ${i}`, artwork: '' }));
  assert.equal(musicShowingRange('albums', big, slice(MUSIC_PAGE_SIZE), false, 1, MUSIC_PAGE_SIZE), 'Showing 25-48 of 120');
  assert.equal(musicShowingRange('albums', view, slice(16), false, 2, MUSIC_PAGE_SIZE), 'Showing 49-64 of 64');
  // The counts are library-wide and the count command has no search argument to
  // carry, so 'of 64' beside three search hits would quote a number that has
  // nothing to do with what is showing.
  assert.equal(musicShowingRange('albums', view, LIBRARY.albums, true, 0, MUSIC_PAGE_SIZE), '');
  // Nothing on screen has no range either, and the line leaves the screen.
  assert.equal(musicShowingRange('albums', view, [], false, 0, MUSIC_PAGE_SIZE), '');
});

test('the progress bar measures the queue clock against the track length', () => {
  // 1:24 of 3:56, the mockup's own numbers.
  assert.equal(musicProgressPercent(NOW_PLAYING.elapsed, NOW_PLAYING.duration), (84 / 236) * 100);
  assert.equal(musicTimeLabel(NOW_PLAYING.elapsed), '1:24');
  assert.equal(musicTimeLabel(NOW_PLAYING.duration), '3:56');
  assert.equal(musicTimeLabel(3848), '1:04:08');
  assert.equal(musicTimeLabel(0), '0:00');
  assert.equal(musicTimeLabel(-5), '0:00');
  assert.equal(musicTimeLabel(Number.NaN), '0:00');
  // A track with no length has nothing to measure against - live radio arrives
  // this way - so the bar stays empty rather than filling on the strength of a
  // clock that has nowhere to go, and no NaN reaches the width.
  assert.equal(musicProgressPercent(12, 0), 0);
  assert.equal(musicProgressPercent(0, 236), 0);
  // The clock can run past the end between two polls; the bar stops at 100.
  assert.equal(musicProgressPercent(300, 236), 100);
});

test('an album card gets its year and credits, and nothing else gets a filler line', () => {
  const [starred, untagged] = LIBRARY.albums;
  assert.equal(musicCardSubtitle(starred), '2009 · Hania Rani');
  // An album the upstream knows nothing about shows only its name, which is
  // what keeps the grid's rows level instead of drifting by one line.
  assert.equal(musicCardSubtitle(untagged), '');
  // A playlist or artist has no second line unless it is starred.
  assert.equal(musicCardSubtitle(LIBRARY.playlists[0]), 'Family favorite');
  assert.equal(musicCardSubtitle(LIBRARY.playlists[1]), '');
  // Credits without a year still read, and a blank credit is dropped rather
  // than printed as a separator around nothing.
  assert.equal(musicCardSubtitle({ uri: 'a', name: 'n', favorite: false, artwork: '', artists: ['', 'Kiasmos'] }), 'Kiasmos');
  assert.equal(musicCardSubtitle({ uri: 'a', name: 'n', favorite: false, artwork: '', year: 0 }), '');
});

test('a failed music request becomes something a family member can act on', () => {
  assert.match(musicErrorMessage(new Error('music is not configured')), /switched off/i);
  assert.match(musicErrorMessage(new Error('MUSIC IS NOT CONFIGURED')), /switched off/i);
  assert.match(musicErrorMessage(new Error('music service unavailable')), /not answering/i);
  assert.match(musicErrorMessage(new Error('music assistant unreachable')), /could not reach/i);
  assert.match(musicErrorMessage(new Error('no music player is configured')), /allowlist/i);
  assert.match(musicErrorMessage(new Error('that music player is not available')), /not one of the household players/i);
  assert.match(musicErrorMessage(new Error('volume must be between 0 and 100')), /0 and 100/);
  // Anything the server did not recognise is passed through rather than dressed
  // up as a guess, and a total absence of information still reads as a sentence.
  assert.equal(musicErrorMessage(new Error('unexpected upstream payload')), 'unexpected upstream payload');
  assert.match(musicErrorMessage(null), /unavailable right now/i);
  assert.equal(musicIsNotConfigured(new Error('music is not configured')), true);
  assert.equal(musicIsNotConfigured(new Error('music service unavailable')), false);
  assert.equal(musicIsNotConfigured(null), false);
});

test('the collection is reused briefly while playback state keeps polling', () => {
  assert.equal(MUSIC_LIBRARY_CACHE_MS, 60_000);
  assert.equal(MUSIC_STATUS_POLL_MS, 5_000);
  assert.equal(MUSIC_SEARCH_DEBOUNCE_MS, 350);
  // The server refuses a search term longer than this, so the page caps it too.
  assert.equal(MUSIC_SEARCH_MAX_CHARS, 100);
  assert.ok(MUSIC_LIBRARY_CACHE_MS > MUSIC_STATUS_POLL_MS);
});

test('the music page is routed', () => {
  const app = sourceOf('../src/App.tsx');
  assert.match(app, /const Music = lazyPage\(\(\) => import\('\.\/pages\/Music'\)/);
  assert.match(app, /<Route path="\/music" element=\{<Allowed to="music\.view"><Music \/><\/Allowed>\} \/>/);
});

test('the music permissions gate the dock, the routes, and the writes', () => {
  // The dock entry is hidden by a permission, not by a role check, and the
  // routes honour the same switch: hiding music from a session has to hide the
  // data as well as the button that would have fetched it.
  const nav = sourceOf('../src/components/layout/navItems.tsx');
  assert.match(nav, /to: '\/music', label: 'Music', permission: 'music\.view',/);
  const router = sourceOf('../../server/internal/api/router.go');
  assert.match(router, /r\.With\(auth\.RequirePermission\("music\.view"\)\)\.Route\("\/api\/music"/);
  // Every role the schema allows already holds music.view, so no family member
  // or kiosk loses a page they had before the gate existed - and the dock reads
  // the same ResolvePermissions output that /api/auth/me returns.
  const permissions = sourceOf('../../server/internal/auth/permissions.go');
  const roles = [...permissions.matchAll(/"(admin|parent|kid|kiosk)": \{([\s\S]*?)\n\t\},/g)];
  assert.deepEqual(roles.map((role) => role[1]).sort(), ['admin', 'kid', 'kiosk', 'parent']);
  for (const [, , body] of roles) {
    assert.match(body, /"music\.view":\s+true/);
  }

  // Reading the library is not driving the house. The two writes sit behind a
  // second permission, so a kid session browses read-only while the kitchen
  // kiosk - the whole point of the feature - keeps driving the speakers.
  const music = sourceOf('../../server/internal/api/music.go');
  assert.match(music, /r\.With\(auth\.RequirePermission\("music\.control"\)\)\.Post\("\/play"/);
  assert.match(music, /r\.With\(auth\.RequirePermission\("music\.control"\)\)\.Post\("\/control"/);
  for (const [, role, body] of roles) {
    if (role === 'kid') {
      assert.doesNotMatch(body, /"music\.control":\s+true/);
    } else {
      assert.match(body, /"music\.control":\s+true/);
    }
  }
  // The page greys its controls from the same permission the server enforces,
  // rather than guessing from the role.
  const page = musicPageSource();
  assert.match(page, /hasPermission\('music\.control'\)/);
});

test('the music helpers need no accommodations in the app client', () => {
  // The music surface is what this test file imports, so it is written to load
  // as it is: imports only of plain neighbours, no import.meta.env, no DOM at module scope. That is
  // why it is its own module instead of the bottom of client.ts - the
  // alternative was bending a production client around the node:test runner.
  const music = sourceOf('../src/api/music.ts');
  const musicCode = music.replace(/^\s*\/\/.*$/gm, '');
  for (const [line] of musicCode.matchAll(/^import .*$/gm)) assert.match(line, /from '\.\/music\w+\.ts';$/);
  assert.doesNotMatch(musicCode, /import\.meta\.env/);
  // The client is back to what Vite expects, with nothing left in it for the
  // test runner's benefit.
  const client = sourceOf('../src/api/client.ts');
  assert.match(client, /^import \{ toJpegFile \} from '\.\.\/lib\/toJpeg';$/m);
  assert.doesNotMatch(client, /from '\.\.\/lib\/toJpeg\.ts'/);
  assert.match(client, /^const BASE_URL = import\.meta\.env\.VITE_API_URL \|\| '';$/m);
  assert.doesNotMatch(client, /import\.meta\.env\?/);
  // And the page takes its music contract from the music module: the client
  // import line names nothing but the fetch helper.
  const page = musicPageSource();
  assert.match(page, /^import \{ api \} from '\.\.\/api\/client';$/m);
  assert.match(page, /^} from '\.\.\/api\/music';$/m);
});

test('AC16: the shipped Lovelace view drives the same default speaker', () => {
  // AC16 holds whether the dashboard is a Lovelace view or the custom FamOS
  // page. The FamOS half is covered by the routing test above; the Lovelace
  // half is configured by hand, so its automated guard is the artifact itself:
  // docs/lovelace/music-view.yaml, which is what gets pasted into a dashboard,
  // parsed here rather than regex-matched as prose.
  const view = parseLovelaceView(sourceOf('../../docs/lovelace/music-view.yaml'));
  assert.equal(view.type, 'view');
  assert.equal(view.title, 'Music');
  assert.equal(view.cards.length, 1, 'the view ships exactly one card');
  assert.equal(view.cards[0].type, 'media-control');
  assert.match(view.cards[0].entity, /^media_player\./);

  // The documentation points at that file, quotes the same card, and keeps the
  // two facts a reader needs: the official integration, and that the card's
  // entity and the server's default speaker are different ids for one queue
  // that change together.
  const docs = sourceOf('../../docs/music-assistant.md');
  assert.match(docs, /docs\/lovelace\/music-view\.yaml/);
  assert.match(docs, /home-assistant\.io\/integrations\/music_assistant/);
  const quoted = parseLovelaceView(docs.match(/```yaml\n([\s\S]*?)```/)[1]);
  assert.deepEqual(quoted.cards, view.cards, 'the documented snippet and the shipped view must not drift');
  assert.equal(quoted.type, view.type);
  assert.match(docs, /both\s+the default speaker in Settings and this card's entity have to change/);
  // And the docs promise the two dashboards agree about the speaker.
  assert.match(docs, /agree about what the living room speaker is doing/);
  // The custom web page is the other half of AC16 and stays documented.
  assert.match(docs, /The Music page \(`\/music`\)/);
});

// A deliberately small reader for the subset of YAML the shipped view uses:
// comments, top-level scalars, and one list of flat maps under `cards`.
// Anything else - a nested list, an anchor, a folded scalar - throws, so the
// AC16 test cannot quietly stop checking something because the file grew.
function parseLovelaceView(source) {
  const lines = source
    .split('\n')
    .map((text, index) => ({ line: index + 1, text: text.replace(/\s+#.*$/, '').trimEnd() }))
    .filter(({ text }) => text !== '' && !text.trimStart().startsWith('#'));
  const view = { cards: [] };
  let inCards = false;
  let card = null;
  for (const { line, text } of lines) {
    if (!/^\s/.test(text)) {
      inCards = false;
      card = null;
      const scalar = text.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
      if (!scalar) throw new Error(`line ${line}: not a top-level key`);
      if (scalar[1] === 'cards') {
        if (scalar[2] !== '') throw new Error(`line ${line}: cards must be a list`);
        inCards = true;
        continue;
      }
      view[scalar[1]] = scalar[2];
      continue;
    }
    const item = text.match(/^\s*-\s+([A-Za-z_][\w-]*):\s*(.*)$/);
    if (item) {
      if (!inCards) throw new Error(`line ${line}: a list outside cards`);
      card = { [item[1]]: item[2] };
      view.cards.push(card);
      continue;
    }
    const nested = text.match(/^\s{2,}([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!nested || !card) throw new Error(`line ${line}: unsupported YAML`);
    card[nested[1]] = nested[2];
  }
  return view;
}

test('the music page renders the library, favorites and a persistent player', () => {
  const page = musicPageSource();
  assert.match(page, /export function Music\(\)/);
  // The four tabs come from one list, so a tab cannot appear on the screen
  // without its listing being named in the same place.
  assert.deepEqual(MUSIC_SECTIONS.map((entry) => entry.id), ['favorites', 'playlists', 'albums', 'artists']);
  assert.deepEqual(MUSIC_SECTIONS.map((entry) => entry.label), ['Favorites', 'Playlists', 'Albums', 'Artists']);
  assert.match(page, /MUSIC_SECTIONS\.map/);
  assert.match(page, /activeSection\.label/);
  assert.match(page, /aria-labelledby="music-section-heading"/);
  assert.match(page, /item\.artwork/);
  assert.match(page, /type="search"/);
  assert.match(page, /maxLength=\{MUSIC_SEARCH_MAX_CHARS\}/);
  assert.match(page, /staleTime: MUSIC_LIBRARY_CACHE_MS/);
  assert.match(page, /refetchInterval: MUSIC_STATUS_POLL_MS/);
  assert.match(page, /aria-label="Now playing"/);
  const css = styles();
  assert.match(page, /className="music-page"/);
  assert.match(css, /\.music-page \{[^}]*height: 100%/);
  assert.match(css, /\.music-library-page \{[^}]*overflow: clip/);
  assert.match(page, /className="music-library-footer/);
  assert.match(page, /role="group"/);
  assert.match(page, /aria-pressed=\{section === entry\.id\}/);
  assert.match(page, /music-tabs grid grid-cols-4/);
  assert.match(page, /role="search"[\s\S]{0,2000}role="group"/);
  assert.match(page, /aspect-square/);
  // As many covers in a row as the room beside the player allows.
  assert.match(css, /\.music-page-grid \{[^}]*repeat\(auto-fill/);
  assert.match(page, /useState<MusicSectionId>\('playlists'\)/);
  assert.match(page, /className="music-player"/);
  assert.doesNotMatch(css, /\.horizon-bottom\.music-shell-bottom/);
  assert.match(css, /\.music-cover\[data-album="true"\] \{ width: min\(75%/);
  assert.match(sourceOf('../src/components/layout/Shell.tsx'), /className="horizon-bottom"/);
  assert.doesNotMatch(page, /Listening on/);
  // The volume slider is drawn rather than native: a native one keeps its own
  // grey groove, a foreign object beside the progress track the mockup draws
  // the same slider next to.
  assert.match(page, /horizon-range/);
  assert.match(styles(), /\.horizon-range::-webkit-slider-thumb/);
  // The section header quotes how many items the collection holds, and the
  // line under the grid says which slice of them is on screen.
  assert.match(page, /musicSectionCount\(section, view, favorites \? view\.favorites\.length : items\.length, searching\)/);
  assert.match(page, /musicShowingRange\(/);
  assert.match(page, /musicCardSubtitle\(item\)/);
  assert.match(page, /\['previous', playAction, 'stop', 'next'\]/);
  assert.match(page, /aria-label=\{action\[0\]\.toUpperCase\(\) \+ action\.slice\(1\)\}/);
  assert.match(page, /aria-label=\{`Volume for \$\{speakerName\}`\}/);
  assert.match(page, /window\.addEventListener\('offline', sync\)/);
  // The bar renders from the filtered payload and the derived two lines, never
  // from the raw fetch, and favorites come from the server's own listing.
  assert.match(page, /musicNowPlayingLines\(view\)/);
  assert.match(page, /nowPlaying\?\.artwork/);
  assert.doesNotMatch(page, /status\.data\?\.(track|artist|artwork)/);
  assert.equal(musicLibraryPath({ section: 'favorites', sort: 'added' }), '/api/music/library?section=favorites&sort=added');
  assert.equal(musicLibraryPath({ section: 'players' }), '/api/music/library?section=players');
  // The queue clock can be changed using the same native controls as volume.
  assert.match(page, /musicProgressPercent\(/);
  assert.match(page, /musicTimeLabel\(/);
  assert.match(page, /aria-label="Playback position"/);
  assert.match(page, /MUSIC_SEEK_PATH, \{ player: selectedPlayer, queueItemId, position \}/);
  // A library larger than one page stays reachable through the server's
  // paging: two arrows at the edge of the listing, each naming the way it
  // moves, and each only offered when there is a page to turn.
  assert.match(page, /<PagerArrow direction="previous"/);
  assert.match(page, /<PagerArrow direction="next"/);
  assert.match(page, /aria-label=\{direction === 'previous' \? 'Previous page' : 'Next page'\}/);
  assert.doesNotMatch(page, /'Load more'/);
});

// Tailwind v4 resolves the spacing scale from --spacing, which this project
// never overrides, so one scale unit is 0.25rem and rem resolves against the
// root font size. src/styles/theme.css raises that root size to 18px only inside a
// (min-width: 120rem) media query, so the kitchen kiosk gets the browser
// default of 16px - which is the number that decides whether w-12 clears the
// 48 px AC11 asks for.
const REM_PX = 16;
const SCALE_UNIT_PX = 0.25 * REM_PX;

function pxOfUtilityValue(value) {
  const stripped = value.replace(/^\[(.+)\]$/, '$1');
  const px = stripped.match(/^(\d+(?:\.\d+)?)px$/);
  if (px) return Number(px[1]);
  const rem = stripped.match(/^(\d+(?:\.\d+)?)rem$/);
  if (rem) return Number(rem[1]) * REM_PX;
  const scale = stripped.match(/^(\d+(?:\.\d+)?)$/);
  if (scale) return Number(scale[1]) * SCALE_UNIT_PX;
  return null;
}

function floorPx(classes, prefixes) {
  let floor = 0;
  for (const token of classes) {
    const sized = token.match(new RegExp(`^(?:${prefixes})-(\\S+)$`));
    if (!sized) continue;
    const px = pxOfUtilityValue(sized[1]);
    if (px === null) continue; // w-full, w-screen, percentages: no fixed floor
    floor = Math.max(floor, px);
  }
  return floor;
}

// Every control the page floors with the shared class, as the class list it
// actually renders: the constant is interpolated into the className, so it is
// substituted back in before the utilities are read.
function flooredControls(source) {
  const sites = source
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('className={') && line.endsWith('}') && line.includes('MUSIC_TOUCH_TARGET_CLASS'))
    .map((line) =>
      line
        .slice('className={'.length, -1)
        .replace(/`/g, '')
        .replace(/\$\{MUSIC_TOUCH_TARGET_CLASS\}/g, ` ${MUSIC_TOUCH_TARGET_CLASS} `)
        .replace(/MUSIC_TOUCH_TARGET_CLASS/g, ` ${MUSIC_TOUCH_TARGET_CLASS} `)
        .split(/\s+/)
        .filter(Boolean),
    );
  const occurrences = source.split('\n').filter((line) => line.includes('MUSIC_TOUCH_TARGET_CLASS') && !/^import |^  MUSIC_TOUCH_TARGET_CLASS,$/.test(line)).length;
  assert.equal(
    sites.length,
    occurrences,
    `found ${sites.length} measurable controls but ${occurrences} uses of the shared class`,
  );
  return sites;
}

test('every music control measures at least 48 px in both dimensions', () => {
  const css = styles();
  // The scale the measurements below resolve against, checked rather than
  // assumed: an overridden --spacing or a raised root font size would change
  // what w-12 means, and the floor would stop meaning 48 px.
  assert.doesNotMatch(css, /--spacing\s*:/);
  assert.doesNotMatch(css, /^html \{ font-size/m);
  assert.match(css, /@media \(min-width: 120rem\)[\s\S]{0,80}html \{ font-size: 18px; \}/);

  const page = musicPageSource();
  const controls = flooredControls(page);
  // Transport buttons, speaker picker, search field, volume slider, the two
  // pager arrows, Try again and the favorite tiles: AC11's list plus everything
  // else a thumb has to hit on the page.
  assert.ok(controls.length >= 9, `expected at least 9 floored controls, found ${controls.length}`);
  for (const classes of controls) {
    const label = classes.filter((token) => /^(?:min-)?(?:h|w)-/.test(token)).join(' ') || classes.slice(0, 3).join(' ');
    const height = floorPx(classes, 'min-h|h');
    const width = floorPx(classes, 'min-w|w');
    assert.ok(height >= MUSIC_TOUCH_TARGET_PX, `${label} floors at ${height}px tall`);
    assert.ok(width >= MUSIC_TOUCH_TARGET_PX, `${label} floors at ${width}px wide`);
  }

  // One size everywhere: the floor covers width as well as height, so a control
  // can never be 48 px tall but narrower than a thumb, and the shared constant
  // is the only place either literal is written. The speaker picker is the
  // control that carries no width of its own and relies on this floor.
  assert.equal(MUSIC_TOUCH_TARGET_PX, 48);
  assert.match(MUSIC_TOUCH_TARGET_CLASS, new RegExp(`min-h-\\[${MUSIC_TOUCH_TARGET_PX}px\\]`));
  assert.match(MUSIC_TOUCH_TARGET_CLASS, new RegExp(`min-w-\\[${MUSIC_TOUCH_TARGET_PX}px\\]`));
  assert.doesNotMatch(page, /min-h-\[\d+px\]/);
  assert.doesNotMatch(page, /min-w-\[\d+px\]/);
  assert.equal(sourceOf('../src/api/music.ts').match(/min-h-\[(\d+)px\]/g).length, 1);
  assert.equal(sourceOf('../src/api/music.ts').match(/min-w-\[(\d+)px\]/g).length, 1);

  // The controls AC11 names by name are among those measured above.
  assert.match(page, /<Select aria-label="Speaker"\s+className=\{`\$\{MUSIC_TOUCH_TARGET_CLASS\} music-speaker-select/);
  assert.match(page, /type="search"[\s\S]{0,400}className=\{`\$\{MUSIC_TOUCH_TARGET_CLASS\} music-search/);
  assert.match(page, /type="range"[\s\S]{0,1800}className=\{`\$\{MUSIC_TOUCH_TARGET_CLASS\} w-0 flex-1 horizon-range/);
  assert.match(page, /music-transport-button/);
});

test('unavailable music explains itself and never reaches Music Assistant directly', () => {
  const page = musicPageSource();
  assert.match(page, /musicErrorMessage\(library\.error\)/);
  assert.match(page, /musicErrorMessage\(status\.error\)/);
  assert.match(page, /musicErrorMessage\(err\)/);
  assert.match(page, /role="alert"/);
  assert.match(page, /api\.post<MusicCommandResponse>\(path, body\)/);
  assert.match(page, /MUSIC_PLAY_PATH/);
  assert.match(page, /MUSIC_CONTROL_PATH/);
  // The server owns the upstream contract: no raw fetch, no Music Assistant
  // command names, and no bearer token anywhere near the browser.
  assert.doesNotMatch(page, /\bfetch\(/);
  assert.doesNotMatch(page, /player_queues|players\/get|get_active_queue/);
  assert.doesNotMatch(page, /MUSIC_ASSISTANT_TOKEN|bearer|8095/i);
  // The docs state the same invariant precisely: no API calls from the
  // browser, with the artwork exception named rather than glossed over -
  // safeArtwork() rewrites root-relative paths to the Music Assistant origin,
  // so image loads do go there directly, credentials stripped.
  const docs = sourceOf('../../docs/music-assistant.md');
  assert.doesNotMatch(docs, /browser never talks to Music Assistant/);
  assert.match(docs, /browser never calls Music Assistant's API/);
  assert.match(docs, /relays configured Music Assistant artwork through FamOS/);
});

test('the deployment only forwards the dev-origins switch for music', () => {
  // Music servers are configured per family in Settings > Integrations >
  // Music, not in the environment, so the compose file must not carry the
  // old per-deployment block - only the development-only origin opt-in.
  const compose = sourceOf('../../docker-compose.yml');
  const apiService = compose.match(/^  api:\n([\s\S]*?)(?=\n  \w)/m)[1];
  for (const name of [
    'MUSIC_ASSISTANT_URL',
    'MUSIC_ASSISTANT_TOKEN',
    'MUSIC_ASSISTANT_FAMILY_ID',
    'MUSIC_ASSISTANT_KIOSK_ID',
    'MUSIC_ASSISTANT_PLAYER_ID',
    'MUSIC_ASSISTANT_ALLOWED_PLAYERS',
  ]) {
    assert.doesNotMatch(apiService, new RegExp(`- ${name}=`));
  }
  assert.match(apiService, /- MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS=\$\{MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS:-false\}/);
  // The server config no longer reads the removed variables either.
  assert.doesNotMatch(sourceOf('../../server/internal/config/config.go'), /MUSIC_ASSISTANT_URL|MUSIC_ASSISTANT_TOKEN/);
  // .env.example and the docs both point at the Settings page instead.
  const env = sourceOf('../../.env.example');
  assert.doesNotMatch(env, /MUSIC_ASSISTANT_URL/);
  assert.match(env, /Settings > Integrations > Music/);
  assert.match(sourceOf('../../docs/music-assistant.md'), /Settings > Integrations > Music/);
});
