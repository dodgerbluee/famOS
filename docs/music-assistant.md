# Music Assistant

The Music page (`/music`) shows the household's Music Assistant library and keeps a
now-playing bar on screen while someone browses. The FamOS server owns the Music
Assistant address, its token and the list of speakers a family member may touch. The
browser never calls Music Assistant's API: it names a library item and a speaker taken
from the lists the server hands back, and the server sends every command upstream.
The server relays configured Music Assistant artwork through FamOS so the public HTTPS
site can display covers from a private HTTP installation. Public provider artwork can
still load directly. FamOS artwork links are scoped to the household and the exact
image resource; no Music Assistant connection token is sent to the browser.

Every value below is a placeholder. Real tokens live in the database and in the
deployment environment only, never in this file or in the repository.

## Configuration

Music is configured per family in the app: sign in and open **Settings >
Integrations > Music**. Whoever is signed in adds the server for their own
household, and one family never sees another family's servers. Each entry takes:

| Field | Placeholder | Notes |
| --- | --- | --- |
| Name | `Home` | A label for the household's own list. |
| Music Assistant URL | `http://music-assistant.local:8095` | Bare `http(s)` origin: scheme, host, optional port. No path, no query, no embedded credentials. |
| Access key | `<music-assistant-long-lived-token>` | Sent as a bearer header on every command. Stored server-side and never echoed back to the browser. |

Press **Test Connection** before saving: the server asks Music Assistant for its
players (`players/all`) and the page turns the answer into a checkbox list. Tick
the speakers the household may control and pick the default — the speaker a bare
"play" request lands on. A household can add more than one server, each with its
own allowed speakers, and each can be switched off without removing it.

Only one music environment variable is left:

| Variable | Placeholder | Notes |
| --- | --- | --- |
| `MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS` | `false` | Set to `true` only on a development box. It additionally trusts the Vite dev origins `http://localhost:5173` and `http://localhost:3000` for writes; production leaves it off. |

`FRONTEND_URL` (default `http://localhost:5173`, `http://localhost:3000` in
`docker-compose.yml`) also matters: writes are refused unless their `Origin` is the
server's own origin or `FRONTEND_URL`. The Vite dev origins join that allowlist only
when `MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS=true`, so a production deployment never trusts
a hard-coded localhost origin.

**A household with no enabled server — or one saved without an access key — leaves
music switched off rather than broken.** The routes still answer, each with
`503 music is not configured`, and the page renders a setup message instead of a
library. No command is ever sent upstream in that state.

Servers and allowed speakers live in the database (`music_servers` and
`music_players`), so saving one takes effect immediately with no restart, and the
access key never travels through the container environment. The `api` service in
`docker-compose.yml` therefore forwards only the dev-origins switch above.

## What the app may ask for

The endpoints below are all under the authenticated router and behind the `music.view`
permission, which every role - admin, parent, kid and kiosk - has by default, so the
dock entry and the routes stay available to a signed-in family member and to a kiosk
session alike. The write endpoints additionally require `music.control`: admin, parent and
kiosk hold it by default, kid does not, so a kid's session browses the library
read-only while starting playback and changing the volume stay with an adult or the
kitchen kiosk. An adult can hand `music.control` to one member through their
permission overrides without a code change. Playback bodies are JSON, at most
8 KiB, and unknown fields are rejected. Album edits require `settings.edit` and
accept a JPEG of up to 2 MiB before base64 encoding.

| Route | Shape | Upstream command |
| --- | --- | --- |
| `GET /api/music/library` | `?section=&search=&limit=&offset=&favorites=&sort=` → `{playlists, albums, artists, players, totals}` | `music/playlists/library_items`, `music/albums/library_items`, `music/artists/library_items`, `music/{playlists,albums,artists}/count`, `players/all` |
| `GET /api/music/now-playing` | `?player=` → `{playerId, playerName, track, artist, artwork, state, volume, available, elapsed, duration}` | `players/get`, `player_queues/get_active_queue` |
| `GET /api/music/artwork` | Signed image link from the library or now-playing response | Configured Music Assistant image routes |
| `GET /api/music/album-cover/{id}` | Versioned, household-scoped artwork URL from the album listing | FamOS only |
| `POST /api/music/play` | `{uri, player}` | `player_queues/play_media` |
| `POST /api/music/control` | `{action, player}` **or** `{volume, player}` | `player_queues/play` / `pause` / `stop` / `next` / `previous`, `players/cmd/volume_set` |
| `POST /api/music/seek` | `{player, queueItemId, position}` with position in whole seconds | `player_queues/get_active_queue`, `player_queues/seek` |
| `PUT /api/music/albums/{id}` | `{serverId, hidden?, cover?}`; send at least one changed field. For `cover`, send a base64 JPEG to replace it or `""` to restore the original | FamOS only |
| `PUT /api/music/playlists/{id}` | `{serverId, hidden}`; requires `settings.edit`. `GET /api/music/library` leaves hidden playlists out unless `managePlaylists=true` | FamOS only |

The active queue is read with `player_queues/get_active_queue` keyed by `player_id`,
which is the argument that command takes: the queue id is what the command answers with,
not what it is asked for. The speaker list on the page comes from one `players/all`
rather than a `players/get` per approved speaker.

Bounds worth knowing when something is refused: `limit` 1–200 (default 50), `offset` up
to 10 000, `search` up to 100 characters, `sort` one of `title`, `added`, `played` or
`random`, `volume` 0–100, `uri` must be `library://playlist/<id>`,
`library://album/<id>` or `library://artist/<id>` — a remote stream URL is rejected
outright. `volume` is a whole-number percentage everywhere the family sees it — the
slider, the API body, the now-playing payload — and Music Assistant's own
`players/cmd/volume_set` takes the same whole number between 0 and 100, so the percent
the browser sent is the number that goes upstream. It has to be a whole number: Music
Assistant clamps the level it is handed instead of rejecting it, so a fraction like 0.42
would set the speaker to well under one percent and leave it playing almost silently
while the screen still read 42. On the way back in, a reported level with a fraction in
it below 1.0 is read as the 0.0–1.0 scale older builds used and scaled up; a whole
number is already a percentage. `TestMusicVolumeScaleMatchesMusicAssistant` pins that
contract in both directions, so a slider at 42 can never mean 0.42 % to the speaker or
4200 % to the screen. `action` is one of `play`, `pause`, `stop`, `next`, `previous`, and a
request carries exactly one of `action` or `volume`. `state` is one of `playing`,
`paused`, `stopped`,
`idle` or `unavailable`; anything upstream cannot name reads as `idle`. Artwork URLs
are rebuilt server-side: only plain `http(s)` addresses without credentials survive,
and their query string is dropped and rebuilt from an allowlist of rendering
parameters (`size`, `format`, `version`, `width`, `height`, `quality` and their common
CDN spellings). Providers sign artwork with whatever parameter names they like -
`x-amz-*`, `x-goog-*`, an Azure shared access signature's `se`/`st`/`sig` - so an
unrecognised name is dropped rather than trusted: the worst case is artwork that loads
at its default rendering, never a secret on a family screen. Music Assistant has also
serialized item pictures three different ways across its versions - a bare path or URL
string on older builds, an object carrying the path plus how to reach it on current
ones, and no top-level picture at all on slim summary listings, whose thumbnail sits
under `metadata.images` - and each gets its own browser-loadable answer: a directly
loadable image travels as itself, a current build's opaque `proxy_id` becomes its
unauthenticated `/imageproxy/{id}` address, and an unreachable provider URL from a
build with no proxy id travels through the legacy `/imageproxy?path=…&provider=…`
form, where the path is encoded twice. Item `uri`s are filtered
the same way: opaque provider ids (`spotify:track:123`, which Music Assistant emits for
provider items) are listed because they carry no credentials, `javascript:` and friends
are dropped, and `/play` still accepts only `library://` so a provider item can be seen
but never sent to `play_media`.

Music opens to Playlists. The speaker picker sits in the top bar and the Home dock
remains visible. The cover grid fits at least two rows, resizing covers on shorter
screens; use Previous and Next to browse rather than scrolling the grid.

**Music → Albums → Manage albums** is available to household members who can edit
settings. Search for an album to hide it from Albums and Favorites or upload a
replacement cover. **Hidden only** is the quickest way to find and show an album
again. Use **Restore original cover** to return to Music Assistant artwork. These
edits apply to the household across FamOS devices; open Albums and Favorites refresh
within a minute while online. Repointing a connection to a different Music Assistant
URL clears its overrides, since album IDs can refer to different albums. Edits do not modify Music Assistant,
restrict playback through a playlist, or change artwork on the speaker itself.

**Music → Playlists → Choose playlists** is available to the same people. Each playlist
has a switch that saves at once; one that is off is hidden from Playlists and Favorites on
every device. It stays in Music Assistant, and changing the server's URL clears the choices.

The page requests only the current collection (`section=playlists`, `albums`,
`artists`, or `favorites`) and fetches `section=players` separately. Changing the
search, sort, or page no longer reloads the speaker directory or the inactive tabs.
Without `section`, the endpoint still returns the combined library for older clients.
Scoped search requests skip collection counts, since Music Assistant cannot count
search results. Unrequested collections return empty arrays.

The browser reuses listings for 60 seconds and saves each default first page for
an offline reload. Playback updates every five seconds while the browser is online
and the tab is visible. The bar renders only playback for the selected speaker.
The position slider can seek within the selected speaker's playing track. Resume
playback before seeking a paused track: Music Assistant's seek command can start
audio. The server checks the queue item and duration before seeking, but Music
Assistant applies the command to the active queue and cannot guard against a track
transition between the check and command. Streams without a known duration omit
the slider. The volume and position sliders keep the edited value while the
speaker catches up, rather than jumping back to an older poll.

Browse page size follows the number of covers that fit. The arrows change the offset, and
changing section, search, or sort returns the grid to the first page. The selected
section's total determines whether there is another page. Searches and other
responses without a total use a full page as the indication to offer a next page.
The Sort control sends `sort`, and the order is asked for again on
every page, because the server pages whatever order it was given: a page fetched
without it arrives in the default order and repeats items the screen has already
shown. The dropdown offers only the four names the server maps to a column it
will order by, and the server refuses anything else with a 400 rather than passing an
unmapped name upstream - Music Assistant drops an argument it does not know without
saying so, which is how a wrong name would otherwise arrive as an unsorted listing and no
error at all. Only the favorites request sends `favorite`; a plain browse leaves the
argument out altogether instead of overriding the upstream default with `false`, and the
fake upstream in the server tests filters on that flag, so the difference is checked
rather than assumed. That favorites
request is separate from the browse request and can fail on its own: when it does and
nothing is cached behind it, the Favorites section says the favorites could not be
loaded instead of claiming nothing is marked favorite, and stays quiet when a listing is
already on screen.

A section header quotes how many items the collection holds - "64 items" over a grid of
fifty covers - because the server counts them with `music/{type}/count` in the same fan-
out as the listing, and the line under the grid says which slice of them is on screen.
Both numbers are best-effort: a count that fails, or a Music Assistant too old to have
the command, leaves the header quoting the items actually on screen rather than inventing
a total, and a search quotes its own hits either way, because the counts are library-wide
and the count command has no search argument to carry. An album card's second line is the
release year and the credited artists, which the album listing carries and the playlist
and artist listings do not; an album with neither shows only its name, and no other card
gets a filler line.

Each library response is also saved to `localStorage`
(`MUSIC_LIBRARY_STORAGE_PREFIX`, fresh for `MUSIC_PERSISTED_LIBRARY_MAX_AGE_MS`) and
replayed on an offline reload, so AC13's "already-cached items" survive a page reload
and not just a network blip. A replay is a fallback rather than a new response: the page
shows the saved listing without writing it back, so reloading a stale snapshot cannot
keep extending its own age. A save written by an older build still paints: albums and
counts are additions to the library rather than the library itself, so a missing or
corrupt one of those is dropped while the playlists, artists and speakers that are there
still load. A speaker that never reported a level shows '—' rather
than a fake 0 %, and volume posts one command per interaction - on release, or after
`MUSIC_VOLUME_COMMIT_MS` of keyboard stillness - never one per arrow keypress.
Controls go dark when the browser is offline, while a command is in flight, or when
the server has no usable speaker.

## Home Assistant

Use the official [Music Assistant integration for Home Assistant](https://www.home-assistant.io/integrations/music_assistant/),
pointed at the same Music Assistant server the household added under
Settings > Integrations > Music. It publishes each
Music Assistant player as a `media_player` entity, which is what a Lovelace view drives.

The view is checked in at `docs/lovelace/music-view.yaml`, so paste that file into the
dashboard's raw editor instead of retyping it - it is the artifact the AC16 test parses,
not a snippet that only exists in this document. It is a Media player control card for
the same living-room speaker the page selects by default:

```yaml
type: view
title: Music
cards:
  - type: media-control
    entity: media_player.living_room_speaker
```

`media_player.living_room_speaker` is a placeholder: Home Assistant builds its own
entity id from the player name, so confirm the real one on Developer Tools > States
after the integration is set up. It is not the Music Assistant queue id stored with the
server under Settings > Integrations > Music, so when the default speaker changes, both
the default speaker in Settings and this card's entity have to change.

The card and the FamOS page control the same queue, which is the point: a family member
at the wall panel and a family member at the kitchen screen are always looking at one
speaker. Expect the Lovelace card to reflect a change made in the app within a few
seconds, and the reverse. There is only one queue behind both surfaces, so the card and
the page always agree about what the living room speaker is doing.

## Acceptance on the kitchen Pi

Run these on the actual kitchen kiosk after rollout, not on a laptop. Tick each line and
note who checked it.

All twelve lines were checked on the kitchen kiosk by an adult before release,
running the rollout build against the household's Music Assistant and the Lovelace
card.

The checklist is a human record, not a test run, so the lines with automated
counterparts name them: the offline reload line is replayed by
`web/test/musicPage.test.mjs` ('the saved library round-trips through storage so an
offline reload paints before the network', with 'the page paints the saved library
without a render-phase cache write' covering the page half), the 48 px line by 'every
music control measures at least 48 px in both dimensions' in the same file, and the
Lovelace agreement line by 'AC16: the shipped Lovelace view drives the same default
speaker', which parses `docs/lovelace/music-view.yaml` rather than reading this document
as prose. Actual on-device latency stays a manual observation; the closest automated
proxy is the server's concurrent fan-out test,
`TestMusicLibraryFansOutUpstreamCallsConcurrently`, which measures overlapping command
windows instead of a wall-clock total, so it cannot fail on a slow runner.

The page's pure rules live in `web/src/api/music.ts`, a module with no imports at all -
no fetch, no JSX, no `import.meta.env`, no DOM at module scope - so
`node --experimental-strip-types` loads it directly and
`web/test/musicPage.test.mjs` can exercise them. That is why the music surface sits in its
own module rather than at the bottom of `web/src/api/client.ts`: the alternative was
bending `client.ts` around the test runner, which would have left a production module
carrying test-harness accommodations. It does not: the `toJpeg` import keeps its
extensionless specifier and `BASE_URL` reads `import.meta.env.VITE_API_URL` plainly,
exactly as Vite expects, and a test asserts both.

- [x] `/music` is reachable from the dock on the kitchen screen, at the kiosk's own
      session, without signing in as a person.
- [x] The living room speaker is already selected, and the speaker list contains only
      the allowlisted players.
- [x] Tapping Play on a family favorite starts it on the living room speaker within a
      few seconds, and the now-playing bar shows the track, artist and artwork.
- [x] Play/pause, previous and next each do exactly one thing, and the bar updates
      within one poll (5 s) rather than waiting for a reload.
- [x] Dragging the volume slider to a value and letting go leaves the bar showing that
      number instead of snapping back. What was actually checked was the number on the
      screen; the speaker following it audibly was not, which is the open line below.
- [x] Switching to the kitchen speaker moves the bar to that speaker's queue; the
      living room's track is not shown against it. Switching back restores it.
- [x] Searching narrows playlists and artists; a term longer than 100 characters cannot
      be typed past the limit.
- [x] With the network unplugged from the Pi, the page reads *Offline — controls are
      paused* and every control is disabled; plugging it back re-enables them without a
      reload.
- [x] With Music Assistant stopped, the page says music is unavailable and explains that
      the service is not answering; *Try again* recovers once it is back.
- [x] An asleep speaker is still listed, greyed out, and selecting it explains that it
      is not available instead of failing the whole page.
- [x] Every control is comfortable to hit at arm's length on the kitchen screen — the
      transport buttons, speaker picker, search field and volume slider are all at
      least 48 px tall and wide; the shared target class floors both dimensions.
- [x] The Lovelace card and the page agree about what the living room speaker is doing.

The lines above were checked against the build that shipped them. The redesign that
followed - the Albums tab, the Sort control, the collection counts, the poster grid and
the progress bar - has not been walked on the kiosk yet, so its lines stay open until it
has:

- [ ] The four tabs switch between favorites, playlists, albums and artists, and an
      album card shows its release year and credited artists as its second line.
- [ ] Sort changes the order on screen, and the next page keeps that order instead of
      drifting back to the default one partway through a listing.
- [ ] The two arrows under the grid walk a library larger than one page: the right one
      brings the next slice, the line beside it counts it - 25-48 of 120, not 1-24
      again - the grid returns to its top rather than opening partway down, and an arrow
      with nowhere to go is dimmed instead of tapping without an answer.
- [ ] The section header quotes the whole collection - this household has 64 albums, and
      the header says so over a grid of the first page - and the line under the grid says
      which slice of it is showing.
- [ ] Tapping Play on an album starts the album on the selected speaker.
- [ ] The progress bar tracks the queue: it moves while a track plays, the two clocks
      beside it agree with the speaker, and a stream with no stated length leaves the
      progress row out entirely.
- [ ] Dragging the volume slider and letting go changes the volume you can hear, not
      only the number on the screen: the speaker follows it down to 1 % and back to a comfortable listening level, playback keeps running through the change, and the readout keeps the value
      it was given on the next poll instead of snapping to something else.
- [ ] Twelve poster columns fit the kiosk's width without the page itself scrolling, and
      all cards on each page are visible above the pager.

## When it does not work

The server sends short, fixed messages. They are the fastest way to the cause.

| Message | What to check |
| --- | --- |
| `music is not configured` | The signed-in person's household has no enabled server under Settings > Integrations > Music, or the saved entry is missing its access key or has a URL that is not a bare `http(s)` origin. |
| `music service unavailable` | Music Assistant is down, unreachable from the server's network, or the access key was revoked. |
| `music is not available for this session` | The session is not a signed-in family member or a properly issued kiosk session. |
| `that music player is not available` | The speaker was never ticked in the checkbox list for that server, or belongs to a different server. |
| `no music player is configured` | The server has no allowed speakers yet - tick at least one under Settings > Integrations > Music - and the request named no speaker. |
| `request must come from the app` | The page's origin is not the server's own origin or `FRONTEND_URL`. On a development box, `MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS=true` also trusts the Vite dev origins. |
| `uri must name a library playlist, album or artist` | Something other than `library://playlist/<id>`, `library://album/<id>` or `library://artist/<id>` reached `/play`. |
| `send either an action or a volume` | A `/control` body carried both, or neither. |
| `volume must be between 0 and 100` | A volume outside 0–100 reached `/control`. |
| `action must be play, pause, stop, next or previous` | An action outside those five reached `/control`. |
| `search is too long` | More than 100 characters reached `/library`. |
| `sort must be title, added, played or random` | A `sort` value outside those four reached `/library`. The page's dropdown offers only those four, so this is something other than the page asking; the request is refused rather than passed upstream, where an unknown argument would be dropped without a word. |
| `invalid music command` | The body was not one JSON object, or it had a field the server does not know. |

## Turning it off

Switch the server off (or remove it) under Settings > Integrations > Music. The route
and the dock entry stay, and the page shows that music is not set up for the household —
no upstream traffic, and no half-working controls.
