package api

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/go-chi/chi/v5"
)

func TestAnAdminInviteIsReadableOnce(t *testing.T) {
	database, call := household(t)
	givePassword(t, database, "mom", momsPassword)
	oldProvider(t, database)
	invite := func(role string) (made struct{ ID, Token string }) {
		t.Helper()
		rec := call("mom", "POST", "/api/invites", `{"role":"`+role+`","currentPassword":"`+momsPassword+`"}`)
		expect(t, rec, 200, "invite")
		if json.Unmarshal(rec.Body.Bytes(), &made); len(made.Token) != 64 {
			t.Fatalf("made %s", rec.Body)
		}
		return made
	}
	accept := func(token, username string) int {
		return call("", "POST", "/api/invites/accept", `{"token":"`+token+`","name":"New","username":"`+username+`","password":"long-enough"}`).Code
	}
	admin, revoked, parent := invite("admin"), invite("admin"), invite("parent")
	var stored string
	database.QueryRow(`SELECT token FROM invite_links WHERE id = ?`, admin.ID).Scan(&stored)
	if stored != db.HashInvite(admin.Token) {
		t.Fatalf("stored as %q", stored)
	}
	list := call("mom", "GET", "/api/invites", "").Body.String()
	if !strings.Contains(list, admin.ID) || !strings.Contains(list, parent.Token) {
		t.Fatalf("list: %s", list)
	}

	// Nothing that an admin can read has it, or the secret of a sign-in provider.
	router, _ := routerFor(database)
	mom := sessionOf(call("", "POST", "/api/auth/login", `{"username":"mom","password":"`+momsPassword+`"}`))
	read := 0
	err := chi.Walk(router.(chi.Router), func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		if method != "GET" || strings.Contains(route, "{") || strings.Contains(route, "*") || strings.HasPrefix(route, "/ws") || strings.Contains(route, "stream") {
			return nil
		}
		read++
		body := send(router, "GET", route, "", mom).Body.String()
		for what, secret := range map[string]string{"an admin invite": admin.Token, "its stored form": stored, "a client secret": "old-secret"} {
			if strings.Contains(body, secret) {
				t.Errorf("%s shows %s", route, what)
			}
		}
		return nil
	})
	if err != nil || read < 40 {
		t.Fatalf("read %d routes: %v", read, err)
	}

	if code := accept(stored, "thief"); code != 404 {
		t.Fatalf("what is stored works as a token: %d", code)
	}
	expect(t, call("mom", "DELETE", "/api/invites/"+revoked.ID, ""), 200, "revoke")
	if code := accept(revoked.Token, "late"); code != 404 {
		t.Fatalf("a revoked invite: %d", code)
	}
	if code := accept(admin.Token, "helper"); code != 200 {
		t.Fatalf("the link itself: %d", code)
	}
	if code := accept(admin.Token, "again"); code != 404 {
		t.Fatalf("a second time: %d", code)
	}
	if code := accept(parent.Token, "other"); code != 200 {
		t.Fatalf("a parent's invite: %d", code)
	}
}

func TestAnAdminInviteSentBeforeStillWorks(t *testing.T) {
	database, call := household(t)
	for _, role := range []string{"admin", "kid"} {
		if _, err := database.Exec(`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES (?1, 'sent-to-' || ?1, 'fam', ?1, 'mom', '2999-01-01T00:00:00Z')`, role); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 { // Each start does this, and may not do it twice to the same one.
		if err := database.Migrate(); err != nil {
			t.Fatal(err)
		}
	}
	var admin, kid string
	database.QueryRow(`SELECT (SELECT token FROM invite_links WHERE id = 'admin'), (SELECT token FROM invite_links WHERE id = 'kid')`).Scan(&admin, &kid)
	if admin != db.HashInvite("sent-to-admin") || kid != "sent-to-kid" {
		t.Fatalf("stored %q and %q", admin, kid)
	}
	for _, role := range []string{"admin", "kid"} {
		expect(t, call("", "POST", "/api/invites/accept", `{"token":"sent-to-`+role+`","name":"New","username":"new-`+role+`","password":"long-enough"}`), 200, role)
	}
}

func TestInviteLinksAreNotLogged(t *testing.T) {
	var out bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(before)
	router, _ := buildTestRouter(t)
	router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/join/very-secret-token", nil))
	if !strings.Contains(out.String(), "/join/") || strings.Contains(out.String(), "very-secret-token") {
		t.Fatalf("logged %s", out.String())
	}
}
