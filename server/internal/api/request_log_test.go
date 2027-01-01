package api

import (
	"bytes"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/go-chi/chi/v5/middleware"
)

func TestTheLogHasNoSecrets(t *testing.T) {
	var out bytes.Buffer
	before := slog.Default()
	defer slog.SetDefault(before)
	slog.SetDefault(slog.New(slog.NewTextHandler(&out, &slog.HandlerOptions{Level: slog.LevelDebug})))
	logged := middleware.RequestLogger(requestLog{})
	seen := ""
	logged(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = r.URL.Query().Get("secret") })).
		ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/kiosks/pending/abc?secret=hush", nil))
	if seen != "hush" {
		t.Error("the page itself lost its query")
	}
	if strings.Contains(out.String(), "hush") || strings.Contains(out.String(), "abc") || !strings.Contains(out.String(), "/api/kiosks/pending/…") {
		t.Errorf("logged %q", out.String())
	}
}

func TestAdminsSeeWhatHappens(t *testing.T) {
	before := slog.Default()
	defer slog.SetDefault(before)
	logs.Start()
	router, _ := buildTestRouter(t)
	send(router, "POST", "/api/setup", newFamily, "")
	mom := sessionOf(signInFrom(router, "192.0.2.1", "mom", "right-one-1"))
	send(router, "GET", "/api/family", "", mom)
	send(router, "POST", "/api/notes", `{"title":"Surprise party","content":"Hush"}`, mom)
	send(router, "GET", "/api/family", "", "")
	signInFrom(router, "192.0.2.1", "mom", "a-wrong-one")
	var seen strings.Builder
	for _, entry := range logs.Recent(slog.LevelInfo) {
		seen.WriteString(entry.Message + " " + entry.Detail + "\n")
	}
	for _, want := range []string{"mom signed in from 192.0.2.1", "POST /api/notes: 201 by: mom", "GET /api/family: 401", "sign-in failed from 192.0.2.1"} {
		if !strings.Contains(seen.String(), want) {
			t.Errorf("the log lacks %q:\n%s", want, seen.String())
		}
	}
	for _, not := range []string{"GET /api/family: 200", "Surprise", "Hush", "a-wrong-one"} {
		if strings.Contains(seen.String(), not) {
			t.Errorf("the log has %q", not)
		}
	}
}
