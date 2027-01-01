package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/background"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
)

// buildTestRouter wires the real router the same way cmd/famos does,
// against an in-memory database with no Frigate configured.
func buildTestRouter(t *testing.T) (http.Handler, *db.DB) {
	t.Helper()
	router, database, _ := buildTestRouterWithHub(t)
	return router, database
}

func buildTestRouterWithHub(t *testing.T) (http.Handler, *db.DB, *Hub) {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	router, hub := routerFor(database)
	return router, database, hub
}

func routerFor(database *db.DB) (http.Handler, *Hub) {
	cfg := &config.Config{SessionSecret: "test-secret"}
	hub := NewHub()
	go hub.Run()
	svc := NewServices(database, cfg)
	batchSvc := service.NewBatchService(database)
	chorePoller := service.NewChorePollerService(database, svc.Vikunja, svc.Cash)
	scheduler := background.NewScheduler(svc.Calendar, svc.Weather, svc.Cash, svc.AI, batchSvc, chorePoller, svc.ChoreTemplates, svc.Activity, database, hub.Broadcast, cfg.Timezone)

	return NewRouter(database, cfg, svc, hub, batchSvc, scheduler), hub
}

// Camera media (live streams, snapshots, event thumbnails) must never be
// reachable anonymously: the deployment is exposed to the internet.
func TestCameraRoutesRequireAuth(t *testing.T) {
	router, database := buildTestRouter(t)

	paths := []string{
		"/api/cameras",
		"/api/cameras/status",
		"/api/cameras/boys/snapshot",
		"/api/cameras/boys/stream",
		"/api/cameras/events",
		"/api/cameras/events/abc123/thumbnail",
		"/api/cameras/frigate/open",
	}

	for _, path := range paths {
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Errorf("anonymous GET %s: got %d, want 401", path, rec.Code)
		}
	}

	familyID := uuid.New().String()
	memberID := uuid.New().String()
	database.Exec(`INSERT INTO families (id, name) VALUES (?, 'Test')`, familyID)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES (?, 'Alex', 'admin', '#89b4fa', ?, 'alex', 'hash')`, memberID, familyID)

	// Both family sessions and paired-kiosk sessions must pass the auth gate
	// (the handlers themselves may still fail on unconfigured Frigate).
	for _, sessionType := range []string{"user", "kiosk"} {
		token, err := auth.CreateSession(database, "test-secret", memberID, sessionType)
		if err != nil {
			t.Fatalf("create %s session: %v", sessionType, err)
		}
		for _, path := range paths {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.AddCookie(&http.Cookie{Name: "session", Value: token})
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code == http.StatusUnauthorized || rec.Code == http.StatusForbidden {
				t.Errorf("%s session GET %s: got %d, want access", sessionType, path, rec.Code)
			}
		}
	}
}

func TestAppRoutesRequireSession(t *testing.T) {
	router, database := buildTestRouter(t)
	bootstrap := map[string]bool{
		"GET /healthz":          true,
		"GET /api/setup/status": true, "POST /api/setup": true,
		"POST /api/auth/login": true, "GET /api/auth/oauth/providers": true,
		"GET /api/auth/oauth/login": true, "GET /api/auth/oauth/callback": true,
		"GET /api/auth/oauth/link": true, "POST /api/auth/oauth/link": true, "DELETE /api/auth/oauth/link": true, "POST /api/invites/accept": true,
		"POST /api/kiosks/pending": true, "GET /api/kiosks/pending/{token}": true, "POST /api/kiosks/claim": true,
	}
	parameters := regexp.MustCompile(`\{[^}]+\}`)
	err := chi.Walk(router.(chi.Routes), func(method, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if bootstrap[method+" "+pattern] {
			return nil
		}
		path := parameters.ReplaceAllString(pattern, "sample")
		for _, cookie := range []string{"", "invalid-session"} {
			req := httptest.NewRequest(method, path, nil)
			if cookie != "" {
				req.AddCookie(&http.Cookie{Name: "session", Value: cookie})
			}
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusUnauthorized || rec.Header().Get("Cache-Control") != "private, no-store" {
				t.Errorf("%s %s returned %d, cache %q without a valid session", method, path, rec.Code, rec.Header().Get("Cache-Control"))
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('family', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id) VALUES
			('adult', 'Adult', 'admin', '#ffffff', 'family'), ('kiosk', 'Tablet', 'kiosk', '#ffffff', 'family');`); err != nil {
		t.Fatal(err)
	}
	for memberID, sessionType := range map[string]string{"adult": "user", "kiosk": "kiosk"} {
		token, err := auth.CreateSession(database, "test-secret", memberID, sessionType)
		if err != nil {
			t.Fatal(err)
		}
		for _, path := range []string{"/api/config", "/api/health", "/api/family", "/api/chore-templates", "/api/chore-templates", "/api/settings"} {
			req := httptest.NewRequest(http.MethodGet, path, nil)
			req.AddCookie(&http.Cookie{Name: "session", Value: token})
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, req)
			if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "private, no-store" {
				t.Errorf("%s session GET %s returned %d, cache %q", sessionType, path, rec.Code, rec.Header().Get("Cache-Control"))
			}
		}
	}
}

func TestWebSocketRequiresSameOriginAndStopsAfterSessionRevoked(t *testing.T) {
	router, database, hub := buildTestRouterWithHub(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('family', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id)
		VALUES ('adult', 'Adult', 'admin', '#ffffff', 'family');`); err != nil {
		t.Fatal(err)
	}
	token, err := auth.CreateSession(database, "test-secret", "adult", "user")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(router)
	defer server.Close()
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws"
	headers := http.Header{"Cookie": {"session=" + token}, "Origin": {"https://other.example"}}
	conn, resp, err := websocket.DefaultDialer.Dial(wsURL, headers)
	if conn != nil {
		conn.Close()
	}
	if resp != nil {
		defer resp.Body.Close()
	}
	if err == nil || resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-origin WebSocket should fail, got response %v and error %v", resp, err)
	}
	origin, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	headers.Set("Origin", origin.String())
	conn, _, err = websocket.DefaultDialer.Dial(wsURL, headers)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	// Wait for registration by sending messages until the authorized socket receives one.
	ticks := time.NewTicker(10 * time.Millisecond)
	defer ticks.Stop()
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-ticks.C:
				hub.Broadcast("authorized", nil)
			case <-stop:
				return
			}
		}
	}()
	if _, msg, err := conn.ReadMessage(); err != nil || !bytes.Contains(msg, []byte("authorized")) {
		t.Fatalf("authenticated socket did not receive a broadcast: %s, %v", msg, err)
	}
	auth.DeleteSession(database, auth.TokenHash(token))
	hub.Broadcast("private-after-logout", nil)
	for {
		_, msg, err := conn.ReadMessage()
		if err != nil {
			if timeout, ok := err.(interface{ Timeout() bool }); ok && timeout.Timeout() {
				t.Fatal("revoked socket stayed open")
			}
			break
		}
		if bytes.Contains(msg, []byte("private-after-logout")) {
			t.Fatal("revoked socket received private data")
		}
	}
}

func TestTheOldCashAddressStillWorks(t *testing.T) {
	_, call := household(t)
	expect(t, call("dad", "GET", "/api/sanders-cash/accounts", ""), 200, "a page from before the update")
	expect(t, call("", "GET", "/api/sanders-cash/accounts", ""), 401, "the same without a session")
}
