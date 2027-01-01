package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

const (
	// musicTestToken is the bearer token the handler sends upstream. It must
	// never appear in a browser response.
	musicTestToken = "ma-test-token-4f7a"

	// musicAppOrigin is the origin a same-origin browser sends. httptest
	// requests carry example.com as their host, so the app origin matches it.
	musicAppOrigin = "http://example.com"

	musicFamilyID       = "family-music"
	musicOtherFamilyID  = "family-other"
	musicParentID       = "member-parent"
	musicKidID          = "member-kid"
	musicOtherParentID  = "member-other-parent"
	musicKitchenKioskID = "member-kitchen-kiosk"
	musicDenKioskID     = "member-den-kiosk"

	musicPlayerLivingRoom = "player-living-room"
	musicPlayerKitchen    = "player-kitchen"
	musicPlayerPatio      = "player-patio"
)

// musicSessions is the cast of characters these routes have to tell apart:
// people in the configured family, people from somewhere else, the one kiosk
// that was approved, kiosks that were not, and a kid whose permissions were
// widened by hand.
var musicSessions = map[string]*auth.UserInfo{
	"parent":             {MemberID: musicParentID, FamilyID: musicFamilyID, Name: "Alex", Role: "admin", SessionType: "user"},
	"kid":                {MemberID: musicKidID, FamilyID: musicFamilyID, Name: "Wren", Role: "kid", SessionType: "user"},
	"kid-with-control":   {MemberID: musicKidID, FamilyID: musicFamilyID, Name: "Wren", Role: "kid", SessionType: "user", Overrides: map[string]bool{"music.control": true}},
	"other-family":       {MemberID: musicOtherParentID, FamilyID: musicOtherFamilyID, Name: "Nadia", Role: "admin", SessionType: "user"},
	"kitchen-kiosk":      {MemberID: musicKitchenKioskID, FamilyID: musicFamilyID, Name: "Kitchen", Role: "kiosk", SessionType: "kiosk"},
	"den-kiosk":          {MemberID: musicDenKioskID, FamilyID: musicFamilyID, Name: "Den", Role: "kiosk", SessionType: "kiosk"},
	"foreign-kiosk":      {MemberID: musicDenKioskID, FamilyID: musicOtherFamilyID, Name: "Den", Role: "kiosk", SessionType: "kiosk"},
	"kiosk-user-session": {MemberID: musicKitchenKioskID, FamilyID: musicFamilyID, Name: "Kitchen", Role: "kiosk", SessionType: "user"},
}

// musicCommand is one command as the Music Assistant stand-in saw it.
type musicCommand struct {
	name      string
	args      map[string]any
	authority string
	messageID string
}

func musicCall(name string, args map[string]any) musicCommand {
	return musicCommand{name: name, args: args}
}

// musicCallWindow is one command's wall-clock window at the stand-in: when the
// request arrived and when the reply went out. The fan-out test compares the
// windows with each other instead of comparing the reload against a deadline,
// because "these commands were in flight at the same moment" is a structural
// fact about the handler, while "the reload took under 600ms" is a fact about
// how busy the machine running the test happens to be.
type musicCallWindow struct {
	name    string
	started time.Time
	ended   time.Time
}

// musicAssistantFixture stands in for the household's Music Assistant server.
// It records every command so a test can insist the handler sent exactly the
// one command it is allowed to send, and nothing else.
type musicAssistantFixture struct {
	t      *testing.T
	server *httptest.Server

	mu         sync.Mutex
	calls      []musicCommand
	windows    []musicCallWindow
	failure    int
	failures   map[string]int
	delays     map[string]time.Duration
	queueState string
}

// A PNG signature and IHDR prefix are sufficient for content-type detection.
var musicTestPNG = []byte("\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")

func musicWantArtworkRelay(t *testing.T, raw, resource string) {
	t.Helper()
	u, err := url.ParseRequestURI(raw)
	if err != nil || u.IsAbs() || u.Path != "/api/music/artwork" || u.Query().Get("image") != resource || u.Query().Get("sig") == "" {
		t.Errorf("artwork = %q, want signed same-origin URL for %q", raw, resource)
	}
}

func newMusicAssistantFixture(t *testing.T) *musicAssistantFixture {
	t.Helper()

	fixture := &musicAssistantFixture{t: t}
	fixture.server = httptest.NewServer(http.HandlerFunc(fixture.handle))
	t.Cleanup(fixture.server.Close)
	return fixture
}

// failWith makes every command come back rejected, with a body that carries
// upstream internals.
func (f *musicAssistantFixture) failWith(status int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.failure = status
}

// failCommandWith makes one named command come back rejected while every other
// one still answers, until the next reset. It stands in for a Music Assistant
// build that does not know that command at all, which is how a handler that
// treats an optional read as a required one gets caught: the library still has
// to arrive.
func (f *musicAssistantFixture) failCommandWith(command string, status int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.failures == nil {
		f.failures = map[string]int{}
	}
	f.failures[command] = status
}

// delayFor makes every command with this name take at least d to answer. It
// stands in for a slow Music Assistant so a test can insist the handler fans
// its commands out in parallel instead of waiting on them one after another.
func (f *musicAssistantFixture) delayFor(command string, d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.delays == nil {
		f.delays = map[string]time.Duration{}
	}
	f.delays[command] = d
}

func (f *musicAssistantFixture) reset() {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = nil
	f.windows = nil
	f.failures = nil
}

func (f *musicAssistantFixture) recorded() []musicCommand {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]musicCommand(nil), f.calls...)
}

// recordedWindows returns the same commands as recorded() with the moment each
// one arrived and the moment each one was answered.
func (f *musicAssistantFixture) recordedWindows() []musicCallWindow {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]musicCallWindow(nil), f.windows...)
}

func (f *musicAssistantFixture) handle(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodGet && r.URL.Path == "/image/playlist/2" {
		if r.Header.Get("Authorization") != "" || r.Header.Get("Cookie") != "" {
			f.t.Error("artwork request forwarded credentials")
		}
		w.Write(musicTestPNG)
		return
	}
	started := time.Now()

	var payload struct {
		Command   string         `json:"command"`
		MessageID string         `json:"message_id"`
		Args      map[string]any `json:"args"`
	}
	if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
		f.t.Errorf("music handler posted a body that is not a command: %v", err)
	}

	call := musicCommand{
		name:      payload.Command,
		args:      payload.Args,
		authority: r.Header.Get("Authorization"),
		messageID: payload.MessageID,
	}

	defer func() {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.windows = append(f.windows, musicCallWindow{name: call.name, started: started, ended: time.Now()})
	}()

	f.mu.Lock()
	f.calls = append(f.calls, call)
	failure := f.failure
	if per, rejected := f.failures[call.name]; rejected {
		failure = per
	}
	delay := f.delays[call.name]
	f.mu.Unlock()

	if delay > 0 {
		time.Sleep(delay)
	}

	if r.URL.Path != "/api" {
		f.t.Errorf("music command %q posted to %q, want /api", call.name, r.URL.Path)
	}

	if failure != 0 {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(failure)
		fmt.Fprintf(w, `{"error":"token %s rejected while reading /opt/music-assistant/tokens.json"}`, musicTestToken)
		return
	}

	writeJSON(w, http.StatusOK, f.answer(call))
}

// answer replies the way Music Assistant does: the command's return value as
// raw JSON, with extra fields a family screen has no business seeing.
func (f *musicAssistantFixture) answer(call musicCommand) any {
	switch call.name {
	case "music/playlists/library_items":
		return musicFavoriteFilter([]map[string]any{
			{"uri": "library://playlist/1", "name": "Dinner Jazz", "favorite": true,
				"image": "https://art.example.test/cover/1.png", "provider": "library", "version": 12},
			{"uri": "library://playlist/2", "name": "Road Trip", "favorite": false,
				"image": "/image/playlist/2", "duration": 3600},
			// Neither a usable uri nor a usable name: must be dropped.
			{"uri": "javascript:alert(1)", "name": "Bogus", "favorite": false, "image": "javascript:alert(1)"},
			{"uri": "library://playlist/4", "name": "   ", "favorite": false,
				"image": "https://art.example.test/cover/4.png"},
			// A provider item with an opaque uri: no '//' and no host, but
			// displayable, so it must be listed rather than silently dropped.
			{"uri": "spotify:playlist:37i9dQZF1", "name": "Provider Daily", "favorite": false, "image": ""},
			// A current Music Assistant item: the picture is an object, and
			// only Music Assistant can resolve it, so it travels by its
			// opaque proxy id.
			{"uri": "library://playlist/5", "name": "Proxy Covers", "favorite": false,
				"image": map[string]any{"type": "thumb", "path": "https://art.example.test/cover/5.png",
					"provider": "spotify", "remotely_accessible": false, "proxy_id": "a1b2c3d4e5f6a7b8"}},
			// A slim summary listing: no top-level picture at all, the
			// thumbnail it means for a list view sits under metadata.images.
			{"uri": "library://playlist/6", "name": "Summary Thumb", "favorite": false,
				"metadata": map[string]any{"images": []any{
					map[string]any{"type": "fanart", "path": "https://art.example.test/fanart/6.jpg",
						"provider": "library", "remotely_accessible": true},
					map[string]any{"type": "thumb", "path": "/image/playlist/6/preview",
						"provider": "library", "remotely_accessible": false},
				}}},
			// An unreachable provider URL from a build with no proxy id: the
			// legacy proxy form, where the path is encoded twice.
			{"uri": "library://playlist/7", "name": "Legacy Proxy", "favorite": false,
				"image": map[string]any{"type": "thumb", "path": "https://art.example.test/cover/7.png?stamp=render7",
					"provider": "qobuz", "remotely_accessible": false}},
		}, call)
	case "music/albums/library_items":
		return musicFavoriteFilter([]map[string]any{
			// An album listing is the only one that carries a release year and
			// credited artists, and they are what gives an album card its
			// second line.
			{"uri": "library://album/1", "name": "Kind of Blue", "favorite": true, "year": 1959,
				"artists": []any{map[string]any{"name": "Miles Davis", "artist_id": "a-1"}},
				"image": map[string]any{"type": "thumb", "path": "https://art.example.test/album/1.jpg",
					"provider": "library", "remotely_accessible": true}},
			{"uri": "library://album/2", "name": "A Love Supreme", "favorite": false, "year": 1965,
				"artists": []any{map[string]any{"name": "John Coltrane"}}, "image": "/image/album/2"},
			// An album with neither a year nor a credit: both fields must be left
			// out of the response rather than sent as 0 and an empty list.
			{"uri": "library://album/3", "name": "Untitled Sessions", "favorite": false,
				"year": 0, "artists": []any{}, "image": "/image/album/3"},
			// Credits arrive blank, oversized and normal in one listing: the
			// blank is dropped, the oversized one clipped like any other name,
			// and the rest keep their order.
			{"uri": "library://album/4", "name": "Many Credits", "favorite": false, "year": 2001,
				"artists": []any{map[string]any{"name": "   "},
					map[string]any{"name": strings.Repeat("c", musicMaxNameLen+40)},
					map[string]any{"name": "The Band"}},
				"image": "/image/album/4"},
			// A listing that omits the artists key entirely, the way a slim
			// summary may: no credit at all, not an empty one.
			{"uri": "library://album/5", "name": "No Credits Key", "favorite": false,
				"image": "/image/album/5"},
		}, call)
	case "music/albums/get":
		if call.args["provider_instance_id_or_domain"] != "library" || call.args["allow_update_metadata"] != false {
			f.t.Errorf("unexpected album lookup: %v", call.args)
		}
		id, _ := call.args["item_id"].(string)
		if id == "10001" {
			return map[string]any{"uri": "library://album/10001", "name": "Far Side"}
		}
		for _, item := range f.answer(musicCall("music/albums/library_items", map[string]any{"limit": float64(200)})).([]map[string]any) {
			if item["uri"] == "library://album/"+id {
				return item
			}
		}
		return nil
	case "music/artists/library_items":
		return musicFavoriteFilter([]map[string]any{
			// A fragment is stripped; credentials are dropped outright.
			{"uri": "library://artist/7", "name": "The Rivera Choir", "favorite": true,
				"image": "https://art.example.test/artist/7.jpg?size=large#v2"},
			{"uri": "library://artist/8", "name": "Secret Streams", "favorite": false,
				"image": "https://token:hunter2@art.example.test/artist/8.jpg"},
			// A signed provider URL: the credential-bearing query parameters
			// must be stripped, the harmless ones kept.
			{"uri": "library://artist/9", "name": "Signed Covers", "favorite": false,
				"image": "https://art.example.test/artist/9.jpg?size=large&token=hunter2&signature=deadbeef"},
			// An Azure shared access signature: none of its parameter names
			// (sv, se, st, sig, sp) were pre-named by any blocklist, and the
			// allowlist drops every one of them before the browser sees it.
			{"uri": "library://artist/10", "name": "Signed Access", "favorite": false,
				"image": "https://art.example.test/artist/10.jpg?sv=2021-08-06&se=hunter2&st=deadbeef&sig=deadbeef&sp=rl"},
			// A current Music Assistant marks some images directly loadable:
			// the object's path is a full URL and travels as-is.
			{"uri": "library://artist/11", "name": "Direct Covers", "favorite": false,
				"image": map[string]any{"type": "thumb", "path": "https://art.example.test/artist/11.jpg",
					"provider": "library", "remotely_accessible": true}},
		}, call)
	case "music/playlists/count", "music/albums/count", "music/artists/count":
		// The count command spells its starred filter favorite_only, which is
		// not the name the listing command uses for the same filter, and it
		// takes no search argument at all. The stand-in reads only the name the
		// live server reads, so a handler that sends the listing's spelling
		// gets the unfiltered total back and fails its assertion rather than
		// quietly sizing a favorites section against the whole library.
		counts, known := musicFixtureTotals[call.name]
		if !known {
			f.t.Errorf("count asked for a listing the stand-in does not size: %q", call.name)
			return 0
		}
		if only, _ := call.args["favorite_only"].(bool); only {
			return counts.starred
		}
		return counts.all
	case "players/all":
		return []map[string]any{
			{"player_id": musicPlayerLivingRoom, "name": "Living Room Speaker",
				"available": true, "power": true, "volume_level": 42, "platform": "sonos"},
			{"player_id": musicPlayerKitchen, "name": "Kitchen Speaker",
				"available": true, "power": false},
			{"player_id": musicPlayerPatio, "name": "Patio Speaker", "available": false},
		}
	case "players/get":
		switch call.args["player_id"] {
		case musicPlayerLivingRoom:
			return map[string]any{"player_id": musicPlayerLivingRoom, "name": "Living Room Speaker",
				"available": true, "power": true, "volume_level": 42, "platform": "sonos"}
		case musicPlayerKitchen:
			return map[string]any{"player_id": musicPlayerKitchen, "name": "Kitchen Speaker",
				"available": true, "power": false, "volume_level": 11}
		case musicPlayerPatio:
			return map[string]any{"player_id": musicPlayerPatio, "name": "Patio Speaker", "available": false}
		default:
			f.t.Errorf("players/get asked for unknown player %v", call.args["player_id"])
			return nil
		}
	case "player_queues/get_active_queue":
		// The live server keys the queue by player_id and answers with the
		// track's own display fields at the top of the queue item, the full
		// track one level down under media_item. It answers a request that
		// leaves player_id out with a server error, which the stand-in can
		// only report as its own failure.
		playerID, ok := call.args["player_id"].(string)
		if !ok {
			f.t.Errorf("get_active_queue asked without a player_id: %v", call.args)
			return map[string]any{"state": "idle"}
		}
		if playerID == musicPlayerKitchen {
			// A queue item with no full track under it: the only name the
			// upstream filled in is the queue item's own display name, which
			// it formats as "Artist - Title", and there is no length or
			// picture at all.
			return map[string]any{
				"queue_id": "queue-kitchen", "name": "Kitchen Speaker", "active": true,
				"state": "playing", "current_index": 0, "elapsed_time": 12.5,
				"current_item": map[string]any{"queue_item_id": "4",
					"name": "Glenn Miller - Moonlight Serenade", "image": ""},
			}
		}
		f.mu.Lock()
		state := f.queueState
		f.mu.Unlock()
		if state == "" {
			state = "playing"
		}
		return map[string]any{
			"queue_id": "queue-living-room", "name": "Living Room Speaker", "active": true,
			"state": state, "current_index": 2, "elapsed_time": 84.6,
			"current_item": map[string]any{
				"queue_item_id": "9", "name": "Glenn Miller - Moonlight Serenade",
				"duration": 214.9, "image": "",
				"media_item": map[string]any{
					"uri": "library://track/9", "name": "Moonlight Serenade", "duration": 214.9,
					"artists": []any{map[string]any{"name": "Glenn Miller", "artist_id": "a-9"},
						map[string]any{"name": "   "}},
					// The queue item's own picture is blank here, so the now-playing
					// artwork has to come from the full track's thumbnails.
					"metadata": map[string]any{"images": []any{
						map[string]any{"type": "fanart", "path": "https://art.example.test/fanart/9.jpg",
							"provider": "library", "remotely_accessible": true},
						map[string]any{"type": "thumb", "path": "https://art.example.test/track/9.jpg",
							"provider": "library", "remotely_accessible": true},
					}},
				},
			},
		}
	case "player_queues/play", "player_queues/pause", "player_queues/next",
		"player_queues/previous", "player_queues/stop", "player_queues/play_media", "player_queues/seek", "players/cmd/volume_set":
		return nil
	default:
		f.t.Errorf("music handler sent unexpected command %q with args %v", call.name, call.args)
		return nil
	}
}

// musicFavoriteFilter stands in for library_items' favorite argument the way
// the stand-in has to answer every other argument: Music Assistant returns
// starred items only for a favorite request, and the whole collection for the
// same command without it. A fixture that ignored the flag would let a handler
// that always sends it, or never sends it, look correct. It reads that one name
// and no other because the live server takes unknown keyword arguments quietly:
// a handler that sends the filter under a name the upstream does not read gets
// the unfiltered collection back, which is the mistake this fixture exists to
// catch.
func musicFavoriteFilter(items []map[string]any, call musicCommand) []map[string]any {
	only, ok := call.args["favorite"].(bool)
	if !ok || !only {
		return items
	}
	filtered := make([]map[string]any, 0, len(items))
	for _, item := range items {
		if favorite, _ := item["favorite"].(bool); favorite {
			filtered = append(filtered, item)
		}
	}
	return filtered
}

// musicFixtureTotals is how many items each stand-in listing holds in all and
// how many of them are starred. Both numbers match the usable items the
// listings above hand back, so a screen that heads a section "6 items" and
// footers it "Showing 1-2 of 6" is quoting something the fixture agrees with.
var musicFixtureTotals = map[string]struct{ all, starred int }{
	"music/playlists/count": {all: 6, starred: 1},
	"music/albums/count":    {all: 5, starred: 1},
	"music/artists/count":   {all: 5, starred: 1},
}

// musicTestConfig is the deployment-level configuration the handler still reads
// from the environment: the app origin for the CSRF gate and the dev-origins
// opt-in. The Music Assistant URL, token, family and speakers are no longer
// here - they live in the database per family.
func musicTestConfig() *config.Config {
	return &config.Config{
		FrontendURL:                   musicAppOrigin,
		MusicAssistantAllowDevOrigins: true,
	}
}

// musicTestDB opens a fresh in-memory database with the two families every
// scenario needs. The music tables arrive through Migrate, exactly as they do
// in a real deployment.
func musicTestDB(t *testing.T) *db.DB {
	t.Helper()

	database, err := db.New(":memory:")
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	if _, err := database.Exec(
		`INSERT INTO families (id, name) VALUES (?, 'Music Family'), (?, 'Other Family')`,
		musicFamilyID, musicOtherFamilyID,
	); err != nil {
		t.Fatalf("seed families: %v", err)
	}
	return database
}

// musicSeedServer adds one enabled Music Assistant entry for the family,
// pointed at the stand-in, and allows its three speakers through. The
// living-room speaker is the default, matching what the library and now-playing
// tests expect to see first.
func musicSeedServer(t *testing.T, svc *service.MusicService, familyID, url string) *service.MusicServer {
	t.Helper()

	server, err := svc.CreateServer(familyID, "Home", url, musicTestToken)
	if err != nil {
		t.Fatalf("create music server: %v", err)
	}
	if err := svc.SetPlayers(server.ID, familyID, []service.MusicPlayer{
		{PlayerID: musicPlayerLivingRoom, Name: "Living Room Speaker", IsDefault: true},
		{PlayerID: musicPlayerKitchen, Name: "Kitchen Speaker"},
		{PlayerID: musicPlayerPatio, Name: "Patio Speaker"},
	}); err != nil {
		t.Fatalf("allow players: %v", err)
	}
	return server
}

// musicTestRouter mounts the handler under test exactly as the authenticated
// router mounts it, against a service backed by the given database. The session
// is chosen per request by header, standing in for the auth middleware that
// owns the 401 gate in production.
func musicTestRouter(t *testing.T, svc *service.MusicService, cfg *config.Config) http.Handler {
	t.Helper()

	router := chi.NewRouter()
	router.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if user, ok := musicSessions[req.Header.Get("X-Test-Session")]; ok {
				req = req.WithContext(auth.WithUser(req.Context(), user))
			}
			next.ServeHTTP(w, req)
		})
	})
	router.Route("/api/music", NewMusicHandler(svc, cfg).Routes)
	return router
}

// setupMusicAPI starts the Music Assistant stand-in, seeds the configured
// family's server against it, and mounts the handler the way the authenticated
// router does.
func setupMusicAPI(t *testing.T) (*musicAssistantFixture, http.Handler) {
	t.Helper()

	fixture := newMusicAssistantFixture(t)
	svc := service.NewMusicService(musicTestDB(t))
	musicSeedServer(t, svc, musicFamilyID, fixture.server.URL)
	return fixture, musicTestRouter(t, svc, musicTestConfig())
}

// musicGet sends a read as the named session. An empty session name sends the
// request with no user in the context at all.
func musicGet(t *testing.T, handler http.Handler, session, path string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequest(http.MethodGet, path, nil)
	if session != "" {
		req.Header.Set("X-Test-Session", session)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// musicWrite sends a write the way a same-origin browser does: session, origin
// and a JSON content type.
func musicWrite(t *testing.T, handler http.Handler, session, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	return musicSend(t, handler, session, path, body, musicAppOrigin, "application/json")
}

func musicSend(t *testing.T, handler http.Handler, session, path, body, origin, contentType string) *httptest.ResponseRecorder {
	t.Helper()

	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	if session != "" {
		req.Header.Set("X-Test-Session", session)
	}
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

// musicWantCommands fails unless the assistant saw exactly these commands, in
// this order, with these arguments. Passing none asserts that a refused
// request never reached Music Assistant. Every command must also authenticate
// itself and carry its own message id.
func musicWantCommands(t *testing.T, fixture *musicAssistantFixture, want ...musicCommand) {
	t.Helper()

	got := fixture.recorded()
	if len(got) != len(want) {
		names := make([]string, 0, len(got))
		for _, call := range got {
			names = append(names, call.name)
		}
		t.Fatalf("assistant saw %d command(s) %v, want %d", len(got), names, len(want))
	}

	seenIDs := make(map[string]bool, len(got))
	for i, call := range got {
		if call.name != want[i].name {
			t.Errorf("command %d was %q, want %q", i, call.name, want[i].name)
		}
		if !reflect.DeepEqual(call.args, want[i].args) {
			t.Errorf("command %q args = %#v, want %#v", want[i].name, call.args, want[i].args)
		}
		if call.authority != "Bearer "+musicTestToken {
			t.Errorf("command %q authorization = %q, want the configured bearer token", call.name, call.authority)
		}
		if call.messageID == "" {
			t.Errorf("command %q was sent without a message id", call.name)
		} else if seenIDs[call.messageID] {
			t.Errorf("message id %q was reused across music commands", call.messageID)
		}
		seenIDs[call.messageID] = true
	}
}

// musicWantCommandsUnordered is musicWantCommands without the order
// requirement: GetLibrary fans its upstream calls out in parallel, so which
// command reaches Music Assistant first is the runtime's business, not the
// test's. The multiset of commands and arguments must still match exactly.
func musicWantCommandsUnordered(t *testing.T, fixture *musicAssistantFixture, want ...musicCommand) {
	t.Helper()

	got := fixture.recorded()
	if len(got) != len(want) {
		names := make([]string, 0, len(got))
		for _, call := range got {
			names = append(names, call.name)
		}
		t.Fatalf("assistant saw %d command(s) %v, want %d", len(got), names, len(want))
	}

	seenIDs := make(map[string]bool, len(got))
	matched := make([]bool, len(want))
	for _, call := range got {
		if call.authority != "Bearer "+musicTestToken {
			t.Errorf("command %q authorization = %q, want the configured bearer token", call.name, call.authority)
		}
		if call.messageID == "" {
			t.Errorf("command %q was sent without a message id", call.name)
		} else if seenIDs[call.messageID] {
			t.Errorf("message id %q was reused across music commands", call.name)
		}
		seenIDs[call.messageID] = true

		found := false
		for i, w := range want {
			if !matched[i] && call.name == w.name && reflect.DeepEqual(call.args, w.args) {
				matched[i] = true
				found = true
				break
			}
		}
		if !found {
			t.Errorf("assistant saw unexpected command %q with args %#v", call.name, call.args)
		}
	}
	for i, w := range want {
		if !matched[i] {
			t.Errorf("assistant never saw command %q with args %#v", w.name, w.args)
		}
	}
}

// musicPeakConcurrency is the largest number of command windows that cover the
// same instant, found by sweeping their start and end edges in time order. It
// turns recorded traffic into a count instead of a duration: five commands that
// were in flight together prove a fan-out, and no wall-clock threshold is
// involved, so a loaded test runner cannot make the claim false.
func musicPeakConcurrency(windows []musicCallWindow) int {
	type edge struct {
		at    time.Time
		start bool
	}
	edges := make([]edge, 0, len(windows)*2)
	for _, window := range windows {
		edges = append(edges, edge{at: window.started, start: true}, edge{at: window.ended, start: false})
	}
	sort.Slice(edges, func(i, j int) bool {
		if edges[i].at.Equal(edges[j].at) {
			// A command that starts as another ends still counts as overlap:
			// both were in flight at that instant.
			return edges[i].start
		}
		return edges[i].at.Before(edges[j].at)
	})

	peak, live := 0, 0
	for _, edge := range edges {
		if edge.start {
			live++
			if live > peak {
				peak = live
			}
			continue
		}
		live--
	}
	return peak
}

// musicWantLibraryCommands is the upstream fan-out one library reload costs:
// three listings, one player listing and three counts. The listings carry the
// browser's search, page and starred filter; the counts carry only the starred
// filter, and under the different name their own command uses for it, because
// a count has no search argument to carry and no page to be a page of.
func musicWantLibraryCommands(t *testing.T, fixture *musicAssistantFixture, listing map[string]any, favorites bool) {
	t.Helper()

	countArgs := map[string]any{}
	if favorites {
		countArgs["favorite_only"] = true
	}
	musicWantCommandsUnordered(t, fixture,
		musicCall("music/playlists/library_items", listing),
		musicCall("music/albums/library_items", listing),
		musicCall("music/artists/library_items", listing),
		musicCall("players/all", map[string]any{}),
		musicCall("music/playlists/count", countArgs),
		musicCall("music/albums/count", countArgs),
		musicCall("music/artists/count", countArgs),
	)
}

// musicWantNoLeak insists a response carries neither the upstream credential
// nor anything from an upstream error body.
func musicWantNoLeak(t *testing.T, rec *httptest.ResponseRecorder) {
	t.Helper()

	body := rec.Body.String()
	for _, secret := range []string{musicTestToken, "hunter2", "deadbeef", "/opt/music-assistant", "rejected", "javascript:"} {
		if strings.Contains(body, secret) {
			t.Errorf("response leaks %q: %s", secret, body)
		}
	}
}

func musicDecode(t *testing.T, rec *httptest.ResponseRecorder, target any) {
	t.Helper()
	if err := json.Unmarshal(rec.Body.Bytes(), target); err != nil {
		t.Fatalf("decoding response %s: %v", rec.Body.String(), err)
	}
}

// musicArtworkOf finds one item's artwork by uri, the way a family screen's
// cards do, so an assertion does not have to ride on fixture order.
func musicArtworkOf(items []musicLibraryItem, uri string) string {
	for _, item := range items {
		if item.URI == uri {
			return item.Artwork
		}
	}
	return ""
}
