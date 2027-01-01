package api

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

func TestMusicRoutesRefuseSessionsOutsideTheHousehold(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	cases := []struct {
		session   string
		want      int
		writeWant int
		why       string
	}{
		{"parent", http.StatusOK, http.StatusOK, "an adult in the configured family"},
		{"kid", http.StatusOK, http.StatusForbidden, "a kid in the configured family"},
		{"kid-with-control", http.StatusOK, http.StatusOK, "a kid whose overrides grant music.control"},
		{"kitchen-kiosk", http.StatusOK, http.StatusOK, "a kiosk in the configured family"},
		{"den-kiosk", http.StatusOK, http.StatusOK, "a different kiosk in the same family"},
		{"foreign-kiosk", http.StatusServiceUnavailable, http.StatusServiceUnavailable, "a kiosk in a family that added no music"},
		{"kiosk-user-session", http.StatusForbidden, http.StatusForbidden, "a kiosk device on an ordinary user session"},
		{"other-family", http.StatusServiceUnavailable, http.StatusServiceUnavailable, "an adult from a family that added no music"},
		{"", http.StatusForbidden, http.StatusForbidden, "no session in the context"},
	}

	for _, tc := range cases {
		fixture.reset()
		rec := musicGet(t, handler, tc.session, "/api/music/library")
		if rec.Code != tc.want {
			t.Errorf("GET /library as %q (%s): got %d, want %d: %s", tc.session, tc.why, rec.Code, tc.want, rec.Body.String())
		}
		if tc.want != http.StatusOK {
			musicWantCommands(t, fixture)
			musicWantNoLeak(t, rec)
		}
	}

	// The household gate covers the writes too, and the writes carry one more
	// lock behind it: music.control, which a kid session does not hold by
	// default. Either way the refusal lands before Music Assistant is touched.
	for _, tc := range cases {
		fixture.reset()
		rec := musicWrite(t, handler, tc.session, "/api/music/play", `{"uri":"library://playlist/1"}`)
		if rec.Code != tc.writeWant {
			t.Errorf("POST /play as %q (%s): got %d, want %d: %s", tc.session, tc.why, rec.Code, tc.writeWant, rec.Body.String())
		}
		if tc.writeWant != http.StatusOK {
			musicWantCommands(t, fixture)
		}
	}
}

// TestMusicKidSessionsAreReadOnlyByDefault pins the reviewed default: a kid
// session can browse the library and the now-playing card, but starting
// playback or changing the volume is refused before Music Assistant is
// touched. The lock is the music.control permission rather than a hardcoded
// role check, so an adult can hand the same kid the right through an
// override without a code change.
func TestMusicKidSessionsAreReadOnlyByDefault(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	for _, path := range []string{"/api/music/library", "/api/music/now-playing"} {
		fixture.reset()
		if rec := musicGet(t, handler, "kid", path); rec.Code != http.StatusOK {
			t.Errorf("GET %s as a kid: got %d, want 200: %s", path, rec.Code, rec.Body.String())
		}
	}

	for _, tc := range []struct{ path, body string }{
		{"/api/music/play", `{"uri":"library://playlist/1"}`},
		{"/api/music/control", `{"action":"play"}`},
		{"/api/music/control", `{"volume":40}`},
		{"/api/music/seek", `{"queueItemId":"9","position":30}`},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "kid", tc.path, tc.body)
		if rec.Code != http.StatusForbidden {
			t.Errorf("POST %s %s as a kid: got %d, want 403: %s", tc.path, tc.body, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
		musicWantNoLeak(t, rec)
	}

	fixture.reset()
	rec := musicWrite(t, handler, "kid-with-control", "/api/music/play", `{"uri":"library://playlist/1"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play as kid-with-control: got %d, want 200: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerLivingRoom,
		"media":    []any{"library://playlist/1"},
	}))
}

func TestMusicLibraryServesSafeItemsAndPlayers(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	rec := musicGet(t, handler, "parent", "/api/music/library?search=jazz&limit=2&offset=10")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /library returned %d: %s", rec.Code, rec.Body.String())
	}

	// A browse listing sends no starred filter at all. Music Assistant already
	// means "the whole collection" when the argument is absent, so sending an
	// explicit false makes the upstream answer a filter it does not need.
	searchArgs := map[string]any{"search": "jazz", "limit": float64(2), "offset": float64(10)}
	musicWantLibraryCommands(t, fixture, searchArgs, false)

	// Dropping the starred filter must not quietly turn every browse listing
	// into a favorites-only listing: the unstarred playlist below still has to
	// arrive.
	var library musicLibraryResponse
	musicDecode(t, rec, &library)

	if len(library.Playlists) != 2 {
		t.Fatalf("library returned %d playlists, want 2 (bounded and filtered): %s", len(library.Playlists), rec.Body.String())
	}
	first := library.Playlists[0]
	if first.URI != "library://playlist/1" || first.Name != "Dinner Jazz" || !first.Favorite {
		t.Errorf("first playlist = %+v, want the favourited library playlist", first)
	}
	if first.Artwork != "https://art.example.test/cover/1.png" {
		t.Errorf("first playlist artwork = %q, want the upstream artwork url", first.Artwork)
	}
	second := library.Playlists[1]
	musicWantArtworkRelay(t, second.Artwork, "/image/playlist/2")
	cover := musicGet(t, handler, "parent", second.Artwork)
	if cover.Code != http.StatusOK || cover.Header().Get("Content-Type") != "image/png" || string(cover.Body.Bytes()) != string(musicTestPNG) {
		t.Fatalf("signed artwork did not return the upstream image: status %d", cover.Code)
	}
	for _, target := range []string{
		second.Artwork + "x", // altered signature
		strings.Replace(second.Artwork, "%2F2&", "%2F3&", 1), // altered resource
		"/api/music/artwork?image=" + url.QueryEscape("//elsewhere.example.test/image/1"),
	} {
		if bad := musicGet(t, handler, "parent", target); bad.Code != http.StatusNotFound {
			t.Errorf("artwork accepted an invalid ticket: %d", bad.Code)
		}
	}
	if guest := musicGet(t, handler, "", second.Artwork); guest.Code == http.StatusOK {
		t.Error("signed artwork was readable without a session")
	}
	if second.Favorite {
		t.Errorf("second playlist = %+v, want favorite false", second)
	}

	if len(library.Artists) != 2 {
		t.Fatalf("library returned %d artists, want 2", len(library.Artists))
	}
	if want := "https://art.example.test/artist/7.jpg?size=large"; library.Artists[0].Artwork != want {
		t.Errorf("artist artwork = %q, want the fragment stripped to %q", library.Artists[0].Artwork, want)
	}
	if library.Artists[1].Artwork != "" {
		t.Errorf("artist artwork = %q, want artwork with credentials dropped", library.Artists[1].Artwork)
	}

	if len(library.Players) != 3 {
		t.Fatalf("library listed %d players, want the 3 allowlisted ones", len(library.Players))
	}
	living, kitchen, patio := library.Players[0], library.Players[1], library.Players[2]
	if living.ID != musicPlayerLivingRoom || !living.Default || !living.Available || living.Name != "Living Room Speaker" {
		t.Errorf("default player = %+v, want the configured living-room speaker", living)
	}
	if kitchen.ID != musicPlayerKitchen || kitchen.Default || !kitchen.Available {
		t.Errorf("allowlisted player = %+v, want an available non-default speaker", kitchen)
	}
	if patio.ID != musicPlayerPatio || patio.Default || patio.Available {
		t.Errorf("offline player = %+v, want it listed as unavailable", patio)
	}

	musicWantNoLeak(t, rec)

	// Defaults: an unfiltered request still pages and still asks for all three
	// library kinds.
	fixture.reset()
	if rec = musicGet(t, handler, "kid", "/api/music/library"); rec.Code != http.StatusOK {
		t.Fatalf("GET /library without parameters returned %d: %s", rec.Code, rec.Body.String())
	}
	defaultArgs := map[string]any{"search": "", "limit": float64(50), "offset": float64(0)}
	musicWantLibraryCommands(t, fixture, defaultArgs, false)

	// The unbounded request shows every artist, including the ones whose
	// artwork arrives as signed provider URLs: the credential-bearing query
	// parameters are stripped, the harmless ones survive, and neither secret
	// reaches the browser.
	var full musicLibraryResponse
	musicDecode(t, rec, &full)
	if len(full.Artists) != 5 {
		t.Fatalf("library returned %d artists, want 5: %s", len(full.Artists), rec.Body.String())
	}
	if want := "https://art.example.test/artist/9.jpg?size=large"; full.Artists[2].Artwork != want {
		t.Errorf("signed artist artwork = %q, want the credential parameters stripped to %q", full.Artists[2].Artwork, want)
	}
	// An Azure shared access signature hides its credential in parameter
	// names no blocklist pre-named (se, st, sig); the allowlist drops them
	// all, leaving only the bare address.
	if want := "https://art.example.test/artist/10.jpg"; full.Artists[3].Artwork != want {
		t.Errorf("Azure-signed artist artwork = %q, want every unknown parameter dropped, leaving %q", full.Artists[3].Artwork, want)
	}
	// The shapes a current Music Assistant hands pictures in each get their
	// own browser-loadable answer: an image object with a proxy id resolves
	// through Music Assistant's unauthenticated image proxy, a slim summary
	// listing's metadata thumbnail through its preview route, an
	// unreachable provider URL through the legacy double-encoded proxy
	// form, and a directly loadable image travels as itself.
	musicWantArtworkRelay(t, musicArtworkOf(full.Playlists, "library://playlist/5"), "/imageproxy/a1b2c3d4e5f6a7b8?size=256")
	musicWantArtworkRelay(t, musicArtworkOf(full.Playlists, "library://playlist/6"), "/image/playlist/6/preview")
	legacy := "/imageproxy?path=" +
		url.QueryEscape(url.QueryEscape("https://art.example.test/cover/7.png?stamp=render7")) +
		"&provider=qobuz&size=256"
	musicWantArtworkRelay(t, musicArtworkOf(full.Playlists, "library://playlist/7"), legacy)
	if want := "https://art.example.test/artist/11.jpg"; musicArtworkOf(full.Artists, "library://artist/11") != want {
		t.Errorf("directly loadable artwork = %q, want the upstream URL itself %q", musicArtworkOf(full.Artists, "library://artist/11"), want)
	}
	// A provider item with an opaque uri (spotify:playlist:...) carries no
	// '//' and no host, but it is displayable, so it is listed rather than
	// silently dropped. Playback still refuses it at /play.
	var providerListed bool
	for _, item := range full.Playlists {
		if item.URI == "spotify:playlist:37i9dQZF1" {
			providerListed = true
		}
	}
	if !providerListed {
		t.Errorf("library dropped the provider playlist with an opaque uri: %s", rec.Body.String())
	}
	// The counts ride along with the listings so a screen can head a section
	// "5 items" and footer it "Showing 1-5 of 5" instead of only what the page
	// it happens to be holding.
	if full.Totals.Playlists == nil || *full.Totals.Playlists != 6 ||
		full.Totals.Albums == nil || *full.Totals.Albums != 5 ||
		full.Totals.Artists == nil || *full.Totals.Artists != 5 {
		t.Errorf("library totals = %+v, want 6 playlists, 5 albums and 5 artists", full.Totals)
	}
	musicWantNoLeak(t, rec)

	// favorites=true is the one case the starred filter is for, and the upstream
	// answers it with starred items only. The stand-in filters, so a handler
	// that sent the flag on every request - or on none, or under the name the
	// count command uses rather than the listing's - fails here rather than
	// looking correct while the Family favorites section quietly mirrors the
	// whole collection.
	fixture.reset()
	rec = musicGet(t, handler, "parent", "/api/music/library?favorites=true")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /library?favorites=true returned %d: %s", rec.Code, rec.Body.String())
	}
	favoriteArgs := map[string]any{"search": "", "limit": float64(50), "offset": float64(0), "favorite": true}
	musicWantLibraryCommands(t, fixture, favoriteArgs, true)
	var starred musicLibraryResponse
	musicDecode(t, rec, &starred)
	if len(starred.Playlists) != 1 || starred.Playlists[0].URI != "library://playlist/1" {
		t.Errorf("favorites playlists = %+v, want only the starred library playlist", starred.Playlists)
	}
	if len(starred.Artists) != 1 || starred.Artists[0].URI != "library://artist/7" {
		t.Errorf("favorites artists = %+v, want only the starred library artist", starred.Artists)
	}
	for _, item := range append(append([]musicLibraryItem(nil), starred.Playlists...), starred.Artists...) {
		if !item.Favorite {
			t.Errorf("favorites listing contains %q, which is not starred", item.URI)
		}
	}
	if len(starred.Albums) != 1 || starred.Albums[0].URI != "library://album/1" {
		t.Errorf("favorites albums = %+v, want only the starred album", starred.Albums)
	}
	// A starred section is sized by its starred count, not by the whole
	// library. The count command spells that filter favorite_only, and a
	// handler that sends the listing's name instead gets the library-wide
	// number back here.
	if starred.Totals.Playlists == nil || *starred.Totals.Playlists != 1 ||
		starred.Totals.Albums == nil || *starred.Totals.Albums != 1 ||
		starred.Totals.Artists == nil || *starred.Totals.Artists != 1 {
		t.Errorf("favorites totals = %+v, want one starred item per listing", starred.Totals)
	}
	musicWantNoLeak(t, rec)

	for _, path := range []string{
		"/api/music/library?limit=0",
		"/api/music/library?limit=500",
		"/api/music/library?limit=lots",
		"/api/music/library?offset=-1",
		"/api/music/library?offset=999999",
		"/api/music/library?favorites=maybe",
		"/api/music/library?search=" + strings.Repeat("x", 101),
	} {
		fixture.reset()
		if rec = musicGet(t, handler, "parent", path); rec.Code != http.StatusBadRequest {
			t.Errorf("GET %s returned %d, want 400: %s", path, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}
}

func TestMusicAlbumItemsCarryYearAndCreditedArtists(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	rec := musicGet(t, handler, "parent", "/api/music/library")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /library returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantLibraryCommands(t, fixture, map[string]any{"search": "", "limit": float64(50), "offset": float64(0)}, false)

	var library musicLibraryResponse
	musicDecode(t, rec, &library)

	if len(library.Albums) != 5 {
		t.Fatalf("library returned %d albums, want 5: %s", len(library.Albums), rec.Body.String())
	}
	first := library.Albums[0]
	if first.Name != "Kind of Blue" || first.Year != 1959 || len(first.Artists) != 1 || first.Artists[0] != "Miles Davis" {
		t.Errorf("first album = %+v, want the release year and the credit an album card prints", first)
	}
	if want := "https://art.example.test/album/1.jpg"; first.Artwork != want {
		t.Errorf("album artwork = %q, want %q", first.Artwork, want)
	}

	// An album with no year and no credit leaves both fields out of the response
	// entirely: a card that printed "0 · " for an album whose year the upstream
	// never filled in would be a lie, not a blank.
	third := library.Albums[2]
	if third.Year != 0 || third.Artists != nil {
		t.Errorf("album without a year or credit = %+v, want both fields left out", third)
	}
	if body := rec.Body.String(); strings.Contains(body, `"year":0`) || strings.Contains(body, `"artists":[]`) {
		t.Errorf("library response carries an empty year or credit: %s", body)
	}

	// Credits arrive blank, oversized and normal in one listing: the blank is
	// dropped, the oversized name clipped like any other upstream string, and
	// the rest keep the order the upstream gave them.
	fourth := library.Albums[3]
	if len(fourth.Artists) != 2 || fourth.Artists[0] != strings.Repeat("c", musicMaxNameLen)+"…" || fourth.Artists[1] != "The Band" {
		t.Errorf("album credits = %q, want the blank dropped and the oversized name clipped", fourth.Artists)
	}
	if library.Albums[4].Artists != nil {
		t.Errorf("album with no artists key = %+v, want no credit at all", library.Albums[4])
	}
	musicWantNoLeak(t, rec)
}

func TestMusicSortAsksTheUpstreamToOrderTheListing(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	// A sort the screen offers has to reach the upstream as the order field it
	// reads. The names are bound to a fixed map rather than passed through: a
	// query string cannot ask for a column nobody offered, and because the
	// upstream takes unknown arguments quietly, a sort it does not read would
	// answer in an order nobody chose rather than failing. The match is
	// case-insensitive, which is what lets a localized screen send its own
	// capitalization.
	for _, tc := range []struct{ sent, order string }{
		{"title", "sort_name"},
		{"added", "timestamp_added"},
		{"played", "play_count"},
		{"random", "random"},
		{"Added", "timestamp_added"},
	} {
		fixture.reset()
		rec := musicGet(t, handler, "parent", "/api/music/library?sort="+tc.sent)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /library?sort=%s returned %d: %s", tc.sent, rec.Code, rec.Body.String())
		}
		args := map[string]any{"search": "", "limit": float64(50), "offset": float64(0), "order_by": tc.order}
		musicWantLibraryCommands(t, fixture, args, false)
	}

	// No sort at all sends no order_by, which leaves the listing in whatever
	// order the upstream keeps it in rather than asking for one nobody chose.
	fixture.reset()
	if rec := musicGet(t, handler, "parent", "/api/music/library"); rec.Code != http.StatusOK {
		t.Fatalf("GET /library without a sort returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantLibraryCommands(t, fixture, map[string]any{"search": "", "limit": float64(50), "offset": float64(0)}, false)

	// A sort the screen never offers is refused here rather than reaching the
	// upstream, where it would be dropped without a word.
	for _, sort := range []string{"name", "sort_name", "year", "timestamp_added", "; delete from tracks"} {
		fixture.reset()
		rec := musicGet(t, handler, "parent", "/api/music/library?sort="+url.QueryEscape(sort))
		if rec.Code != http.StatusBadRequest {
			t.Errorf("GET /library?sort=%q returned %d, want 400: %s", sort, rec.Code, rec.Body.String())
		}
		if body := rec.Body.String(); !strings.Contains(body, musicBadSort) {
			t.Errorf("GET /library?sort=%q said %q, want it to name %q", sort, body, musicBadSort)
		}
		musicWantCommands(t, fixture)
	}
}

func TestMusicLibrarySurvivesReadsItCannotGet(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	// The counts are an addition to the library, not part of it: a Music
	// Assistant that has never heard of them still gets a library, and a screen
	// with no total to quote shows the page it did get.
	for _, command := range []string{"music/playlists/count", "music/albums/count", "music/artists/count"} {
		fixture.reset()
		fixture.failCommandWith(command, http.StatusInternalServerError)
		rec := musicGet(t, handler, "parent", "/api/music/library")
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /library with %s rejected returned %d: %s", command, rec.Code, rec.Body.String())
		}
		var library musicLibraryResponse
		musicDecode(t, rec, &library)
		if len(library.Playlists) == 0 || len(library.Albums) == 0 || len(library.Artists) == 0 {
			t.Errorf("library with %s rejected = %+v, want every listing that did answer", command, library)
		}
		set := []*int{library.Totals.Playlists, library.Totals.Albums, library.Totals.Artists}
		reported := 0
		for _, total := range set {
			if total != nil {
				reported++
			}
		}
		if reported != 2 {
			t.Errorf("library with %s rejected reported %d totals, want the 2 that answered: %+v",
				command, reported, library.Totals)
		}
		musicWantNoLeak(t, rec)
	}

	// A player listing that fails outright still leaves the family its speakers:
	// they are listed greyed out, in the same order with the default first,
	// rather than the library failing along with the listing.
	fixture.reset()
	fixture.failCommandWith("players/all", http.StatusInternalServerError)
	rec := musicGet(t, handler, "parent", "/api/music/library")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /library with players/all rejected returned %d: %s", rec.Code, rec.Body.String())
	}
	var listed musicLibraryResponse
	musicDecode(t, rec, &listed)
	if len(listed.Players) != 3 {
		t.Fatalf("library listed %d players, want the 3 allowlisted ones even with no listing: %s",
			len(listed.Players), rec.Body.String())
	}
	for i, player := range listed.Players {
		if player.Available {
			t.Errorf("player %d = %+v, want it greyed out when the listing never answered", i, player)
		}
		if player.Name == "" || player.ID == "" {
			t.Errorf("player %d = %+v, want a speaker a screen can still name", i, player)
		}
	}
	if !listed.Players[0].Default {
		t.Errorf("players = %+v, want the default speaker first even with no listing", listed.Players)
	}
	musicWantNoLeak(t, rec)
}

func TestMusicNowPlayingReportsTrackStateAndVolume(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	rec := musicGet(t, handler, "kitchen-kiosk", "/api/music/now-playing")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /now-playing returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture,
		musicCall("players/get", map[string]any{"player_id": musicPlayerLivingRoom}),
		musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom}),
	)

	var now musicNowPlaying
	musicDecode(t, rec, &now)
	if now.PlayerID != musicPlayerLivingRoom || now.PlayerName != "Living Room Speaker" {
		t.Errorf("now playing = %+v, want the configured living-room speaker", now)
	}
	if now.Track != "Moonlight Serenade" || now.Artist != "Glenn Miller" {
		t.Errorf("now playing = %+v, want the queued track and artist", now)
	}
	if now.Artwork != "https://art.example.test/track/9.jpg" {
		t.Errorf("artwork = %q, want the track artwork", now.Artwork)
	}
	if now.State != "playing" {
		t.Errorf("state = %q, want playing", now.State)
	}
	// players/get answers this speaker with volume_level 42, a whole percent;
	// the family screen gets 42 percent.
	if now.Volume == nil || *now.Volume != 42 {
		t.Errorf("volume = %v, want 42", now.Volume)
	}
	if !now.Available {
		t.Errorf("available = false, want the online speaker reported available")
	}
	// The progress bar reads the queue's running clock and the current track's
	// length. Both arrive as fractional seconds; the screen gets whole ones, and
	// a clock that has run past the length is pulled back to it rather than
	// filling a bar that is already full.
	if now.Elapsed != 84 || now.Duration != 214 {
		t.Errorf("progress = %d/%d, want 84 of 214 whole seconds", now.Elapsed, now.Duration)
	}
	musicWantNoLeak(t, rec)

	// An allowlisted alternative is eligible too.
	fixture.reset()
	rec = musicGet(t, handler, "parent", "/api/music/now-playing?player="+musicPlayerKitchen)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /now-playing for the kitchen speaker returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture,
		musicCall("players/get", map[string]any{"player_id": musicPlayerKitchen}),
		musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerKitchen}),
	)
	var alt musicNowPlaying
	musicDecode(t, rec, &alt)
	if alt.PlayerID != musicPlayerKitchen || alt.Volume == nil || *alt.Volume != 11 {
		t.Errorf("kitchen speaker = %+v, want its own volume", alt)
	}
	// Its queue item has no full track under it, so the only name the upstream
	// filled in is the queue item's own display name, which it formats as
	// "Artist - Title". A screen would rather print that than an empty card, and
	// with no length on the item the bar stays empty rather than dividing by
	// nothing.
	if alt.Track != "Glenn Miller - Moonlight Serenade" || alt.Artist != "" || alt.Artwork != "" {
		t.Errorf("kitchen now playing = %+v, want the queue item's display name, no artist and no artwork", alt)
	}
	if alt.Elapsed != 0 || alt.Duration != 0 {
		t.Errorf("kitchen progress = %d/%d, want an empty bar for a track with no length", alt.Elapsed, alt.Duration)
	}

	// An offline speaker is an unavailable state, not an error, and its queue
	// is never queried.
	fixture.reset()
	rec = musicGet(t, handler, "parent", "/api/music/now-playing?player="+musicPlayerPatio)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /now-playing for the offline speaker returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("players/get", map[string]any{"player_id": musicPlayerPatio}))
	var offline musicNowPlaying
	musicDecode(t, rec, &offline)
	if offline.Available || offline.State != musicStateUnavailable {
		t.Errorf("offline speaker = %+v, want state %q and available false", offline, musicStateUnavailable)
	}
	if offline.Track != "" || offline.Artist != "" || offline.Artwork != "" {
		t.Errorf("offline speaker = %+v, want no track details", offline)
	}
	// The upstream never told us the patio speaker's level, so the response
	// must say "unknown" (null) rather than letting 0 read as muted.
	if offline.Volume != nil {
		t.Errorf("offline speaker volume = %d, want null for a speaker that never reported a level", *offline.Volume)
	}

	// A speaker nobody allowlisted is not reachable, whatever its id looks
	// like: unknown, near-miss, differently cased, or hiding a path separator.
	for _, player := range []string{"player-garage", "player-living-roomx", "PLAYER-LIVING-ROOM", "player-living-room%2Fx"} {
		fixture.reset()
		rec = musicGet(t, handler, "parent", "/api/music/now-playing?player="+player)
		if rec.Code != http.StatusForbidden {
			t.Errorf("GET /now-playing for %q returned %d, want 403: %s", player, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}

	// Padding is trimmed rather than read as a different speaker.
	fixture.reset()
	if rec = musicGet(t, handler, "parent", "/api/music/now-playing?player=%20"+musicPlayerLivingRoom+"%20"); rec.Code != http.StatusOK {
		t.Errorf("GET /now-playing for a padded id returned %d, want 200: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture,
		musicCall("players/get", map[string]any{"player_id": musicPlayerLivingRoom}),
		musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom}),
	)
}

func TestMusicScopedLibraryOnlyReadsRequestedData(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	for _, tc := range []struct {
		query string
		want  []musicCommand
	}{
		{"section=albums&limit=24&offset=24&sort=added", []musicCommand{
			musicCall("music/albums/library_items", map[string]any{"search": "", "limit": float64(24), "offset": float64(24), "order_by": "timestamp_added"}),
			musicCall("music/albums/count", map[string]any{}),
		}},
		{"section=artists&search=jazz", []musicCommand{
			musicCall("music/artists/library_items", map[string]any{"search": "jazz", "limit": float64(50), "offset": float64(0)}),
		}},
		{"section=players", []musicCommand{musicCall("players/all", map[string]any{})}},
		{"section=favorites&search=jazz", []musicCommand{
			musicCall("music/playlists/library_items", map[string]any{"search": "jazz", "limit": float64(50), "offset": float64(0), "favorite": true}),
			musicCall("music/albums/library_items", map[string]any{"search": "jazz", "limit": float64(50), "offset": float64(0), "favorite": true}),
			musicCall("music/artists/library_items", map[string]any{"search": "jazz", "limit": float64(50), "offset": float64(0), "favorite": true}),
		}},
	} {
		t.Run(tc.query, func(t *testing.T) {
			fixture.reset()
			rec := musicGet(t, handler, "parent", "/api/music/library?"+tc.query)
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
			}
			musicWantCommandsUnordered(t, fixture, tc.want...)
			var body musicLibraryResponse
			musicDecode(t, rec, &body)
			if body.Playlists == nil || body.Albums == nil || body.Artists == nil || body.Players == nil {
				t.Fatalf("omitted collections must still encode as empty arrays: %s", rec.Body.String())
			}
			if tc.query == "section=players" && len(body.Players) == 0 {
				t.Fatal("speaker directory returned no allowed players")
			}
		})
	}
	fixture.reset()
	if rec := musicGet(t, handler, "parent", "/api/music/library?section=unknown"); rec.Code != http.StatusBadRequest {
		t.Fatalf("unknown section returned %d, want 400", rec.Code)
	}
	musicWantCommands(t, fixture)
}

func TestMusicUpstreamFailureIsNeverForwarded(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	fixture.failWith(http.StatusInternalServerError)

	rec := musicGet(t, handler, "parent", "/api/music/library")
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GET /library against a failing assistant returned %d, want 503: %s", rec.Code, rec.Body.String())
	}
	musicWantNoLeak(t, rec)

	rec = musicGet(t, handler, "parent", "/api/music/now-playing")
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("GET /now-playing against a failing assistant returned %d, want 503: %s", rec.Code, rec.Body.String())
	}
	musicWantNoLeak(t, rec)

	rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("POST /play against a failing assistant returned %d, want 503: %s", rec.Code, rec.Body.String())
	}
	musicWantNoLeak(t, rec)

	rec = musicWrite(t, handler, "parent", "/api/music/control", `{"action":"pause"}`)
	if rec.Code != http.StatusServiceUnavailable {
		t.Errorf("POST /control against a failing assistant returned %d, want 503: %s", rec.Code, rec.Body.String())
	}
	musicWantNoLeak(t, rec)
}

func TestMusicPlaybackIsDisabledWithoutConfiguration(t *testing.T) {
	// A family that added no server, or one missing its URL or token, gets the
	// same "music is not configured" refusal the old missing environment
	// produced: the routes answer, but no command is ever sent upstream.
	cases := map[string]func(t *testing.T, database *db.DB, svc *service.MusicService){
		"no server": func(t *testing.T, database *db.DB, svc *service.MusicService) {
			// The family exists but never added a Music Assistant entry.
		},
		"no token": func(t *testing.T, database *db.DB, svc *service.MusicService) {
			if _, err := svc.CreateServer(musicFamilyID, "Home", "http://127.0.0.1:1", ""); err != nil {
				t.Fatalf("create server: %v", err)
			}
		},
		"no url": func(t *testing.T, database *db.DB, svc *service.MusicService) {
			server, err := svc.CreateServer(musicFamilyID, "Home", "http://127.0.0.1:1", musicTestToken)
			if err != nil {
				t.Fatalf("create server: %v", err)
			}
			// A stored entry can only have a blank URL through a direct write;
			// CreateServer always validates one. Blank it to prove the handler
			// refuses a half-built target rather than reaching for a default.
			if _, err := database.Exec(`UPDATE music_servers SET url = '' WHERE id = ?`, server.ID); err != nil {
				t.Fatalf("blank url: %v", err)
			}
		},
	}

	for name, seed := range cases {
		t.Run(name, func(t *testing.T) {
			database := musicTestDB(t)
			svc := service.NewMusicService(database)
			seed(t, database, svc)
			handler := musicTestRouter(t, svc, musicTestConfig())

			if rec := musicGet(t, handler, "parent", "/api/music/library"); rec.Code != http.StatusServiceUnavailable {
				t.Errorf("GET /library returned %d, want 503: %s", rec.Code, rec.Body.String())
			}
			if rec := musicGet(t, handler, "parent", "/api/music/now-playing"); rec.Code != http.StatusServiceUnavailable {
				t.Errorf("GET /now-playing returned %d, want 503: %s", rec.Code, rec.Body.String())
			}
			if rec := musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`); rec.Code != http.StatusServiceUnavailable {
				t.Errorf("POST /play returned %d, want 503: %s", rec.Code, rec.Body.String())
			}
			if rec := musicWrite(t, handler, "kitchen-kiosk", "/api/music/control", `{"action":"play"}`); rec.Code != http.StatusServiceUnavailable {
				t.Errorf("POST /control returned %d, want 503: %s", rec.Code, rec.Body.String())
			}
		})
	}
}

func TestMusicWithoutAConfiguredFamilyOrSpeakerRefusesService(t *testing.T) {
	t.Run("family added no server", func(t *testing.T) {
		// A session whose family never configured music is refused the same way
		// whether it is an adult or a kiosk: the household gate passes, but
		// there is no server to resolve, so the service is unavailable.
		svc := service.NewMusicService(musicTestDB(t))
		handler := musicTestRouter(t, svc, musicTestConfig())

		for _, request := range []struct{ method, path, session string }{
			{http.MethodGet, "/api/music/library", "other-family"},
			{http.MethodGet, "/api/music/now-playing", "foreign-kiosk"},
		} {
			rec := musicGet(t, handler, request.session, request.path)
			if rec.Code != http.StatusServiceUnavailable {
				t.Errorf("%s %s for a family with no music returned %d, want 503: %s",
					request.method, request.path, rec.Code, rec.Body.String())
			}
		}
	})

	t.Run("server with no allowed speaker", func(t *testing.T) {
		fixture := newMusicAssistantFixture(t)
		svc := service.NewMusicService(musicTestDB(t))
		// An enabled server the family has not yet allowed any speaker on.
		if _, err := svc.CreateServer(musicFamilyID, "Home", fixture.server.URL, musicTestToken); err != nil {
			t.Fatalf("create server: %v", err)
		}
		handler := musicTestRouter(t, svc, musicTestConfig())

		rec := musicGet(t, handler, "parent", "/api/music/now-playing")
		if rec.Code != http.StatusServiceUnavailable {
			t.Errorf("GET /now-playing with no allowed speaker returned %d, want 503: %s", rec.Code, rec.Body.String())
		}
		rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`)
		if rec.Code != http.StatusServiceUnavailable {
			t.Errorf("POST /play with no allowed speaker returned %d, want 503: %s", rec.Code, rec.Body.String())
		}
		// Neither refusal reaches Music Assistant: there is no speaker to drive,
		// so the handler stops before sending any command.
		musicWantCommands(t, fixture)
	})
}

func TestMusicLibraryFansOutUpstreamCallsConcurrently(t *testing.T) {
	// AC13 gives a reload two seconds. The handler fans seven upstream commands
	// out at once, so a slow Music Assistant costs one round trip rather than
	// seven. What is asserted is the shape of the traffic - every command still
	// in flight when the last one started - rather than the reload's elapsed
	// time. A wall-clock threshold measures how loaded the machine running the
	// test happens to be, so it fails on a busy runner even when the handler is
	// perfectly parallel; overlapping windows are a fact about the handler.
	fixture, handler := setupMusicAPI(t)
	fixture.delayFor("music/playlists/library_items", 300*time.Millisecond)
	fixture.delayFor("music/albums/library_items", 300*time.Millisecond)
	fixture.delayFor("music/artists/library_items", 300*time.Millisecond)
	fixture.delayFor("players/all", 300*time.Millisecond)
	fixture.delayFor("music/playlists/count", 300*time.Millisecond)
	fixture.delayFor("music/albums/count", 300*time.Millisecond)
	fixture.delayFor("music/artists/count", 300*time.Millisecond)

	rec := musicGet(t, handler, "parent", "/api/music/library")
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /library returned %d: %s", rec.Code, rec.Body.String())
	}

	musicWantLibraryCommands(t, fixture, map[string]any{"search": "", "limit": float64(50), "offset": float64(0)}, false)

	windows := fixture.recordedWindows()
	if len(windows) != 7 {
		t.Fatalf("assistant saw %d commands, want 7 windows to compare", len(windows))
	}
	if peak := musicPeakConcurrency(windows); peak != 7 {
		t.Errorf("at most %d of the 7 upstream commands were in flight at once, want all 7 together: %s",
			peak, musicDescribeWindows(windows))
	}
}

// musicDescribeWindows lists each command with the instant it arrived, so a
// concurrency failure says which command was left behind.
func musicDescribeWindows(windows []musicCallWindow) string {
	oldest := windows[0].started
	parts := make([]string, 0, len(windows))
	for _, window := range windows {
		parts = append(parts, fmt.Sprintf("%s +%dms", window.name, window.started.Sub(oldest).Milliseconds()))
	}
	return strings.Join(parts, ", ")
}

func TestMusicDevOriginsRequireExplicitOptIn(t *testing.T) {
	// localhost:5173 and localhost:3000 are development frontends. A browser
	// can claim any origin it likes, so production must refuse them unless
	// MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS says this deployment is a dev box.
	fixture := newMusicAssistantFixture(t)
	svc := service.NewMusicService(musicTestDB(t))
	musicSeedServer(t, svc, musicFamilyID, fixture.server.URL)

	strictCfg := musicTestConfig()
	strictCfg.MusicAssistantAllowDevOrigins = false
	strict := musicTestRouter(t, svc, strictCfg)

	fixture.reset()
	rec := musicSend(t, strict, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "http://localhost:5173", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("dev origin with the flag off returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	// The refusal happens before Music Assistant is touched.
	musicWantCommands(t, fixture)

	// Refusing the dev origins must not disturb the configured app origin.
	fixture.reset()
	rec = musicWrite(t, strict, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`)
	if rec.Code != http.StatusOK {
		t.Errorf("app origin with the flag off returned %d, want 200: %s", rec.Code, rec.Body.String())
	}

	fixture.reset()
	permissive := musicTestRouter(t, svc, musicTestConfig())
	for _, origin := range []string{"http://localhost:5173", "http://localhost:3000"} {
		rec = musicSend(t, permissive, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, origin, "application/json")
		if rec.Code != http.StatusOK {
			t.Errorf("dev origin %s with the flag on returned %d, want 200: %s", origin, rec.Code, rec.Body.String())
		}
	}
}

func TestStripArtworkQueryKeepsOnlyKnownRenderingParameters(t *testing.T) {
	// The allowlist is the point: a signed URL whose credential parameter
	// names this code has never seen - an Azure shared access signature -
	// still reaches the browser with nothing but its rendering parameters.
	for _, tc := range []struct {
		raw  string
		want string
	}{
		{"", ""},
		{"size=large", "size=large"},
		{"size=large&token=hunter2&signature=deadbeef", "size=large"},
		{"sv=2021-08-06&se=hunter2&st=deadbeef&sig=deadbeef&sp=rl&size=large", "size=large"},
		{"x-amz-credential=hunter2&x-amz-date=20261215T000000Z", ""},
		{"quality=80&width=640", "quality=80&width=640"},
		{"%zz", ""},
	} {
		if got := stripArtworkQuery(tc.raw); got != tc.want {
			t.Errorf("stripArtworkQuery(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestBrowserSafeURIListsOpaqueProviderURIs(t *testing.T) {
	// Music Assistant emits provider items with opaque uris like
	// spotify:track:123: no '//' and no host. They are displayable, so they
	// belong in a listing; libraryMediaURI still refuses them at /play.
	for _, uri := range []string{
		"library://playlist/1",
		"https://example.test/cover.png",
		"spotify:track:123",
		"applemusic:song:1234567890",
	} {
		if !browserSafeURI(uri) {
			t.Errorf("browserSafeURI(%q) = false, want it listed", uri)
		}
	}

	for _, uri := range []string{
		"",
		"/just/a/path",
		"//host/path",
		"javascript:alert(1)",
		"data:text/html;base64,PHNjcmlwdD4=",
		"https://user:pw@example.test/x",
		"https://example.test/x#frag",
		"has space",
	} {
		if browserSafeURI(uri) {
			t.Errorf("browserSafeURI(%q) = true, want it refused", uri)
		}
	}
}
