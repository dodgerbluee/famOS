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

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/config"
	"github.com/sandershome/server/internal/db"
	"github.com/sandershome/server/internal/service"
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
	"parent":             {MemberID: musicParentID, FamilyID: musicFamilyID, Name: "Greg", Role: "admin", SessionType: "user"},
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
			{"uri": "library://artist/7", "name": "The Sanders Choir", "favorite": true,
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

func TestMusicPlaySendsLibraryMediaToTheAllowedQueue(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	rec := musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/2","player":"`+musicPlayerKitchen+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerKitchen,
		"media":    []any{"library://playlist/2"},
	}))

	var played musicCommandResponse
	musicDecode(t, rec, &played)
	if played.Status != "ok" || played.PlayerID != musicPlayerKitchen || played.URI != "library://playlist/2" {
		t.Errorf("play response = %+v, want the accepted player and uri", played)
	}
	musicWantNoLeak(t, rec)

	// With no player in the body the living-room speaker is implied.
	fixture.reset()
	rec = musicWrite(t, handler, "kitchen-kiosk", "/api/music/play", `{"uri":"library://artist/7"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play for an artist returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerLivingRoom,
		"media":    []any{"library://artist/7"},
	}))

	// An album is playable too, because the page lists albums and gives every
	// card a play button: a uri the listing hands out that /play refuses would
	// turn that button into an error message.
	fixture.reset()
	rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://album/1","player":"`+musicPlayerKitchen+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play for an album returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerKitchen,
		"media":    []any{"library://album/1"},
	}))

	for _, tc := range []struct {
		name string
		body string
	}{
		{"remote stream", `{"uri":"https://stream.example.test/live.mp3"}`},
		{"remote lan stream", `{"uri":"http://10.0.0.5:8000/radio"}`},
		{"provider uri", `{"uri":"spotify://playlist/9"}`},
		{"track uri", `{"uri":"library://track/9"}`},
		{"query smuggled in", `{"uri":"library://playlist/1?queue_id=` + musicPlayerKitchen + `"}`},
		{"nested path", `{"uri":"library://playlist/1/2"}`},
		{"credentials", `{"uri":"library://playlist@evil.test/1"}`},
		{"missing uri", `{"player":"` + musicPlayerKitchen + `"}`},
		{"blank uri", `{"uri":"   "}`},
		{"client-named command", `{"uri":"library://playlist/1","command":"players/cmd/volume_set"}`},
		{"client-named queue", `{"uri":"library://playlist/1","queue_id":"` + musicPlayerKitchen + `"}`},
		{"malformed json", `{"uri":`},
		{"two values", `{"uri":"library://playlist/1"}{"uri":"library://playlist/2"}`},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/play", tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("POST /play with %s (%s) returned %d, want 400: %s", tc.name, tc.body, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}

	// A foreign speaker is refused even with a valid uri.
	fixture.reset()
	rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1","player":"player-garage"}`)
	if rec.Code != http.StatusForbidden {
		t.Errorf("POST /play for a foreign speaker returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)

	// Writes need a same-origin JSON body of a sane size.
	fixture.reset()
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "https://elsewhere.example.test", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin POST /play returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("origin-less POST /play returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, musicAppOrigin, "text/plain")
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("POST /play as text/plain returned %d, want 415: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/`+strings.Repeat("a", 9000)+`"}`, musicAppOrigin, "application/json")
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("oversized POST /play returned %d, want 413: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "http://localhost:5173", "application/json")
	if rec.Code != http.StatusOK {
		t.Errorf("POST /play from the development frontend returned %d, want 200: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerLivingRoom,
		"media":    []any{"library://playlist/1"},
	}))
}

func TestMusicControlRunsOnlyTheBoundCommands(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	for _, tc := range []struct {
		action  string
		command string
	}{
		{"play", "player_queues/play"},
		{"pause", "player_queues/pause"},
		{"next", "player_queues/next"},
		{"previous", "player_queues/previous"},
		{"stop", "player_queues/stop"},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "kitchen-kiosk", "/api/music/control",
			`{"action":"`+tc.action+`","player":"`+musicPlayerKitchen+`"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /control %s returned %d: %s", tc.action, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture, musicCall(tc.command, map[string]any{"queue_id": musicPlayerKitchen}))

		var response musicCommandResponse
		musicDecode(t, rec, &response)
		if response.Action != tc.action || response.PlayerID != musicPlayerKitchen {
			t.Errorf("control %s response = %+v, want the action and selected speaker", tc.action, response)
		}
		musicWantNoLeak(t, rec)
	}

	for _, volume := range []struct {
		body string
		want int
	}{
		{`{"volume":0}`, 0},
		// The low end is where a scale mistake hurts: 1 must reach Music
		// Assistant as 1, not as a fraction that clamps to a silent speaker.
		{`{"volume":1}`, 1},
		{`{"volume":100}`, 100},
		{`{"volume":37,"player":"` + musicPlayerKitchen + `"}`, 37},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/control", volume.body)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /control %s returned %d: %s", volume.body, rec.Code, rec.Body.String())
		}
		wantPlayer := musicPlayerLivingRoom
		if volume.want == 37 {
			wantPlayer = musicPlayerKitchen
		}
		// The browser sends a whole percent and players/cmd/volume_set expects
		// a whole percent, so the number is forwarded as it arrived.
		musicWantCommands(t, fixture, musicCall("players/cmd/volume_set", map[string]any{
			"player_id":    wantPlayer,
			"volume_level": float64(volume.want),
		}))

		var changed musicCommandResponse
		musicDecode(t, rec, &changed)
		if changed.Volume == nil || *changed.Volume != volume.want {
			t.Errorf("volume response = %+v, want the percent the browser sent", changed)
		}
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"volume above the range", `{"volume":101}`},
		{"volume below the range", `{"volume":-1}`},
		{"fractional volume", `{"volume":37.5}`},
		{"volume as text", `{"volume":"loud"}`},
		{"unbound action", `{"action":"seek"}`},
		{"power action", `{"action":"power_off"}`},
		{"command injection", `{"action":"players/cmd/volume_set"}`},
		{"action and volume", `{"action":"play","volume":10}`},
		{"neither", `{"player":"` + musicPlayerKitchen + `"}`},
		{"empty object", `{}`},
		{"client-named queue", `{"action":"play","queue_id":"` + musicPlayerKitchen + `"}`},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/control", tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("POST /control with %s (%s) returned %d, want 400: %s", tc.name, tc.body, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}

	fixture.reset()
	rec := musicWrite(t, handler, "parent", "/api/music/control", `{"action":"play","player":"player-garage"}`)
	if rec.Code != http.StatusForbidden {
		t.Errorf("POST /control for a foreign speaker returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)

	fixture.reset()
	rec = musicSend(t, handler, "parent", "/api/music/control", `{"action":"play"}`, "https://elsewhere.example.test", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin POST /control returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)
}

// TestMusicVolumeScaleMatchesMusicAssistant pins the conversion in both
// directions. Music Assistant reports and accepts volume_level as a whole
// percent between 0 and 100 - the scale every FamOS surface already uses -
// while older builds answered with a float between 0.0 and 1.0. Nothing else
// in the handler knows which scale upstream uses, so if that convention ever
// moves, this is the test that says so.
func TestMusicVolumeScaleMatchesMusicAssistant(t *testing.T) {
	for _, tc := range []struct {
		raw  float64
		want int
	}{
		{0, 0},
		// A whole number is already a percent, including at the bottom of the
		// range: a speaker at 1 % must not read as one about to be multiplied
		// back up.
		{1, 1},
		{11, 11},
		{42, 42},
		{100, 100},
		// A value with a fraction in it can only be the old 0.0-1.0 scale, so
		// it is scaled up rather than rounded down to silence.
		{0.11, 11},
		{0.42, 42},
		{0.5, 50},
		{0.99, 99},
		// Out of range in either direction is clamped, never wrapped.
		{-0.2, 0},
		{130, 100},
	} {
		level := tc.raw
		player := maPlayer{PlayerID: musicPlayerLivingRoom, VolumeLevel: &level}
		got := player.volume()
		if got == nil {
			t.Errorf("volume_level %v read as no level at all, want %d percent", tc.raw, tc.want)
			continue
		}
		if *got != tc.want {
			t.Errorf("volume_level %v read as %d percent, want %d", tc.raw, *got, tc.want)
		}
	}

	// A missing level stays missing: an unknown speaker must not read as muted.
	if unknown := (maPlayer{PlayerID: musicPlayerLivingRoom}).volume(); unknown != nil {
		t.Errorf("volume_level absent read as %d, want no level at all", *unknown)
	}

	// The write side is the exact inverse of the read side, so a level the
	// browser sets is the level it reads back on the next poll - and the value
	// that goes upstream is a whole percent, never a fraction of one.
	for _, percent := range []int{0, 1, 11, 37, 42, 50, 100} {
		sent := float64(percent)
		if back := maVolumePercent(sent); back != percent {
			t.Errorf("volume %d goes upstream as %v, which reads back as %d", percent, sent, back)
		}
	}
}

func TestMusicSeekUsesActiveQueueAndChecksCurrentTrack(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	var now musicNowPlaying
	musicDecode(t, musicGet(t, handler, "parent", "/api/music/now-playing"), &now)
	if now.QueueItemID != "9" {
		t.Fatalf("queueItemId = %q, want current item 9", now.QueueItemID)
	}
	lookup := musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom})
	fixture.reset()
	if rec := musicWrite(t, handler, "parent", "/api/music/seek", `{"queueItemId":"9","position":102}`); rec.Code != http.StatusOK {
		t.Fatalf("seek status %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, lookup, musicCall("player_queues/seek", map[string]any{
		"queue_id": "queue-living-room", "position": float64(102),
	}))
	for _, tc := range []struct {
		body        string
		status      int
		checksQueue bool
	}{
		{`{"queueItemId":"8","position":102}`, http.StatusConflict, true},
		{`{"queueItemId":"9","position":215}`, http.StatusBadRequest, true},
		{`{"queueItemId":"9","position":-1}`, http.StatusBadRequest, false},
		{`{"queueItemId":"9"}`, http.StatusBadRequest, false},
		{`{"queueItemId":"9","position":0,"player":"other"}`, http.StatusForbidden, false},
	} {
		fixture.reset()
		if rec := musicWrite(t, handler, "parent", "/api/music/seek", tc.body); rec.Code != tc.status {
			t.Errorf("seek %s: status %d, want %d", tc.body, rec.Code, tc.status)
		}
		if tc.checksQueue {
			musicWantCommands(t, fixture, lookup)
		} else {
			musicWantCommands(t, fixture)
		}
	}
}

func TestMusicSeekDoesNotResumePausedQueue(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	fixture.mu.Lock()
	fixture.queueState = "paused"
	fixture.mu.Unlock()
	rec := musicWrite(t, handler, "parent", "/api/music/seek", `{"queueItemId":"9","position":102}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("seek on a paused queue returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom}))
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
