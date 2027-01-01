package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

// musicIntegrationRequest sends a settings request as the given user, the way
// the auth middleware would after resolving their session.
func musicIntegrationRequest(t *testing.T, router http.Handler, method, path string, body any, user *auth.UserInfo) *httptest.ResponseRecorder {
	t.Helper()

	var payload io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatalf("marshal request body: %v", err)
		}
		payload = strings.NewReader(string(raw))
	}
	req := httptest.NewRequest(method, path, payload)
	req.Header.Set("Content-Type", "application/json")
	if user != nil {
		req = req.WithContext(auth.WithUser(req.Context(), user))
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func musicIntegrationRouter(t *testing.T, database *db.DB) http.Handler {
	t.Helper()

	handler := NewMusicIntegrationHandler(service.NewMusicService(database))
	router := chi.NewRouter()
	router.Get("/api/music/servers", handler.ListServers)
	router.Post("/api/music/servers", handler.CreateServer)
	router.Put("/api/music/servers/{id}", handler.UpdateServer)
	router.Delete("/api/music/servers/{id}", handler.DeleteServer)
	router.Post("/api/music/servers/test", handler.TestConfig)
	router.Post("/api/music/servers/{id}/test", handler.TestServer)
	router.Post("/api/music/servers/{id}/players", handler.SetPlayers)
	return router
}

// musicIntegrationSeed stores one server for the family and returns its id.
func musicIntegrationSeed(t *testing.T, svc *service.MusicService, familyID, name, url, token string) string {
	t.Helper()

	server, err := svc.CreateServer(familyID, name, url, token)
	if err != nil {
		t.Fatalf("create music server: %v", err)
	}
	return server.ID
}

func TestMusicIntegrationServersAreScopedToTheUsersFamily(t *testing.T) {
	database := musicTestDB(t)
	svc := service.NewMusicService(database)
	ours := musicIntegrationSeed(t, svc, musicFamilyID, "Living server", "http://ma.example:8091", musicTestToken)
	theirs := musicIntegrationSeed(t, svc, musicOtherFamilyID, "Cabin server", "http://ma.cabin:8091", "cabin-token")
	if err := svc.SetPlayers(ours, musicFamilyID, []service.MusicPlayer{
		{PlayerID: musicPlayerLivingRoom, Name: "Living Room Speaker", IsDefault: true},
		{PlayerID: musicPlayerKitchen, Name: "Kitchen Speaker"},
	}); err != nil {
		t.Fatalf("allow players: %v", err)
	}

	router := musicIntegrationRouter(t, database)
	parent := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}
	other := &auth.UserInfo{MemberID: musicOtherParentID, FamilyID: musicOtherFamilyID, Role: "admin"}

	// Each family lists only its own servers, with the access key masked.
	rec := musicIntegrationRequest(t, router, http.MethodGet, "/api/music/servers", nil, parent)
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d body=%s", rec.Code, rec.Body.String())
	}
	var servers []service.MusicServer
	if err := json.Unmarshal(rec.Body.Bytes(), &servers); err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].ID != ours {
		t.Fatalf("expected only our family's server, got %+v", servers)
	}
	if servers[0].Token != musicTokenMask {
		t.Fatalf("token should be masked, got %q", servers[0].Token)
	}
	if len(servers[0].Players) != 2 {
		t.Fatalf("expected the allowed players back, got %+v", servers[0].Players)
	}

	rec = musicIntegrationRequest(t, router, http.MethodGet, "/api/music/servers", nil, other)
	if err := json.Unmarshal(rec.Body.Bytes(), &servers); err != nil {
		t.Fatal(err)
	}
	if len(servers) != 1 || servers[0].ID != theirs {
		t.Fatalf("other family sees %+v, want only its own server", servers)
	}

	// Another family's server id is a 404, not a 403: it might not exist.
	rec = musicIntegrationRequest(t, router, http.MethodPut, "/api/music/servers/"+ours,
		map[string]string{"name": "Hijacked"}, other)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("other family updating our server = %d, want 404", rec.Code)
	}
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/"+ours+"/players",
		map[string]any{"players": []any{}}, other)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("other family setting our players = %d, want 404", rec.Code)
	}

	// A session with no family (a bare device token) has no music to configure.
	rec = musicIntegrationRequest(t, router, http.MethodGet, "/api/music/servers", nil,
		&auth.UserInfo{MemberID: "member-device", Role: "admin"})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("familyless user = %d, want 403", rec.Code)
	}
}

// The settings screen maps over whatever the list returns, so an empty family
// must get an empty array: a nil Go slice would marshal to null and the page
// would die on 'null is not an object (evaluating 'e.map')'.
func TestMusicIntegrationEmptyListsAreArraysNotNothing(t *testing.T) {
	database := musicTestDB(t)
	router := musicIntegrationRouter(t, database)
	quiet := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}

	rec := musicIntegrationRequest(t, router, http.MethodGet, "/api/music/servers", nil, quiet)
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d body=%s", rec.Code, rec.Body.String())
	}
	if got := strings.TrimSpace(rec.Body.String()); got != "[]" {
		t.Fatalf("a family with no servers must get an empty array, got %s", got)
	}

	// A fresh server has no speakers yet; its player list must be an array too,
	// because the edit form maps over it.
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers",
		map[string]string{"name": "Bare server", "url": "http://ma.example:8091", "token": musicTestToken}, quiet)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"players":[]`) {
		t.Fatalf("a server with no players must report an empty array, got %s", rec.Body.String())
	}
}

func TestMusicIntegrationServerLifecycle(t *testing.T) {
	database := musicTestDB(t)
	svc := service.NewMusicService(database)
	router := musicIntegrationRouter(t, database)
	user := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}

	// The URL is the one field the handler itself insists on.
	rec := musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers",
		map[string]string{"name": "partial"}, user)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("create without url = %d body=%s, want 400", rec.Code, rec.Body.String())
	}
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers",
		map[string]string{"name": "Cabin", "url": "not a url", "token": "cabin-token"}, user)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("create with a bad url = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers",
		map[string]string{"name": "Cabin", "url": "http://ma.cabin:8091/", "token": "cabin-token"}, user)
	if rec.Code != http.StatusCreated {
		t.Fatalf("create = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created service.MusicServer
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID == "" || created.Token != musicTokenMask || created.FamilyID != musicFamilyID {
		t.Fatalf("created server = %+v", created)
	}
	if !created.Enabled {
		t.Fatal("a new server should start enabled")
	}
	id := created.ID

	// Updating with the masked echo keeps the stored token, and the trailing
	// slash is normalised away on the way in.
	rec = musicIntegrationRequest(t, router, http.MethodPut, "/api/music/servers/"+id,
		map[string]any{"name": "Cabin 2", "url": "http://ma.cabin:8091", "token": musicTokenMask}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("update = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	stored, err := svc.GetServer(id, musicFamilyID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Name != "Cabin 2" || stored.URL != "http://ma.cabin:8091" || stored.Token != "cabin-token" {
		t.Fatalf("stored server after masked update = %+v", stored)
	}

	// A real token replaces the stored one.
	rec = musicIntegrationRequest(t, router, http.MethodPut, "/api/music/servers/"+id,
		map[string]any{"token": "new-token"}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("token update = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	stored, err = svc.GetServer(id, musicFamilyID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Token != "new-token" {
		t.Fatalf("token = %q, want the replacement", stored.Token)
	}

	// Disabling flips the switch without touching anything else.
	rec = musicIntegrationRequest(t, router, http.MethodPut, "/api/music/servers/"+id,
		map[string]any{"enabled": false}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("disable = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	stored, err = svc.GetServer(id, musicFamilyID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.Enabled || stored.Name != "Cabin 2" || stored.Token != "new-token" {
		t.Fatalf("stored server after disable = %+v", stored)
	}

	// Deleting removes the server, and a second delete is a 404.
	rec = musicIntegrationRequest(t, router, http.MethodDelete, "/api/music/servers/"+id, nil, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("delete = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if _, err := svc.GetServer(id, musicFamilyID); err == nil {
		t.Fatal("server still present after delete")
	}
	rec = musicIntegrationRequest(t, router, http.MethodDelete, "/api/music/servers/"+id, nil, user)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("second delete = %d, want 404", rec.Code)
	}
}

func TestMusicIntegrationTestConnectionReturnsPlayers(t *testing.T) {
	fixture := newMusicAssistantFixture(t)
	database := musicTestDB(t)
	svc := service.NewMusicService(database)
	id := musicIntegrationSeed(t, svc, musicFamilyID, "Living server", fixture.server.URL, musicTestToken)

	router := musicIntegrationRouter(t, database)
	user := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}

	rec := musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/test",
		map[string]string{"url": fixture.server.URL, "token": musicTestToken}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("test = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var result musicTestResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if !result.OK {
		t.Fatalf("test result = %+v, want ok", result)
	}
	if len(result.Players) != 3 {
		t.Fatalf("players = %+v, want the three discovered speakers", result.Players)
	}
	if result.Players[0].ID != musicPlayerLivingRoom || !result.Players[0].Available {
		t.Fatalf("first player = %+v", result.Players[0])
	}
	if result.Players[2].Available {
		t.Fatalf("the unavailable patio speaker = %+v, want available=false", result.Players[2])
	}
	// players/all is the name Music Assistant registers for the player listing,
	// and it refuses any other name with HTTP 400. This assertion is the guard
	// against guessing a command that does not exist.
	musicWantCommands(t, fixture, musicCall("players/all", map[string]any{}))

	// Testing a saved server works the same way, using the stored credentials.
	fixture.reset()
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/"+id+"/test", nil, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("test saved = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if !result.OK || len(result.Players) != 3 {
		t.Fatalf("test saved result = %+v", result)
	}
	musicWantCommands(t, fixture, musicCall("players/all", map[string]any{}))
}

func TestMusicIntegrationTestConnectionReportsFriendlyErrors(t *testing.T) {
	fixture := newMusicAssistantFixture(t)
	fixture.failWith(http.StatusUnauthorized)

	database := musicTestDB(t)
	router := musicIntegrationRouter(t, database)
	user := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}

	rec := musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/test",
		map[string]string{"url": fixture.server.URL, "token": "wrong"}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 with ok=false", rec.Code)
	}
	var result musicTestResult
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.OK || result.Message != "the access key was rejected" {
		t.Fatalf("result = %+v, want the rejected-key message", result)
	}
	// The upstream's own error text (and the token inside it) stays server-side.
	if strings.Contains(rec.Body.String(), musicTestToken) || strings.Contains(rec.Body.String(), "tokens.json") {
		t.Fatalf("body leaked upstream internals: %s", rec.Body.String())
	}

	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/test",
		map[string]string{"url": fixture.server.URL}, user)
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.OK || result.Message != "an access key is required" {
		t.Fatalf("result = %+v, want the missing-key message", result)
	}

	// A server that answers and refuses the command is a different fault from a
	// server that never answers at all, and the line has to tell them apart:
	// this is what a wrong Music Assistant address, or a command Music Assistant
	// does not register, looks like in the form.
	fixture.failWith(http.StatusBadRequest)
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/test",
		map[string]string{"url": fixture.server.URL, "token": musicTestToken}, user)
	if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.OK || result.Message != "the server is not answering like Music Assistant" {
		t.Fatalf("result = %+v, want the refused-request message", result)
	}
}

func TestMusicIntegrationSetPlayers(t *testing.T) {
	database := musicTestDB(t)
	svc := service.NewMusicService(database)
	id := musicSeedServer(t, svc, musicFamilyID, "http://ma.example:8091").ID
	router := musicIntegrationRouter(t, database)
	user := &auth.UserInfo{MemberID: musicParentID, FamilyID: musicFamilyID, Role: "admin"}

	// Replacing the list whole drops duplicates and keeps the requested default.
	rec := musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/"+id+"/players",
		map[string]any{
			"players": []map[string]any{
				{"playerId": musicPlayerKitchen, "name": "Kitchen"},
				{"playerId": musicPlayerKitchen, "name": "Kitchen again"},
				{"playerId": "player-study", "name": "Study", "isDefault": true},
			},
		}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("set players = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var saved service.MusicServer
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Players) != 2 {
		t.Fatalf("players = %+v, want the duplicate dropped", saved.Players)
	}
	if got := saved.DefaultPlayerID(); got != "player-study" {
		t.Fatalf("default player = %q, want study", got)
	}
	if saved.Token != musicTokenMask {
		t.Fatalf("the echoed server must not carry the raw token, got %q", saved.Token)
	}

	// An empty list clears the speakers.
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/"+id+"/players",
		map[string]any{"players": []any{}}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("clear players = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Players) != 0 {
		t.Fatalf("players = %+v, want none", saved.Players)
	}

	// Without a flagged default the first kept speaker becomes the default,
	// even when an entry with no id leads the request.
	rec = musicIntegrationRequest(t, router, http.MethodPost, "/api/music/servers/"+id+"/players",
		map[string]any{"players": []map[string]any{
			{"name": "no id"},
			{"playerId": musicPlayerPatio, "name": "Patio"},
			{"playerId": "player-study", "name": "Study"},
		}}, user)
	if rec.Code != http.StatusOK {
		t.Fatalf("set players = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if got := saved.DefaultPlayerID(); got != musicPlayerPatio {
		t.Fatalf("default player = %q, want the first kept speaker", got)
	}
}
