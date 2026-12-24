package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/go-chi/chi/v5"
)

func setupChristmas(t *testing.T) (http.Handler, string) {
	t.Helper()
	dataDir := t.TempDir()
	dir := filepath.Join(dataDir, "christmas")
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	h := NewChristmasHandler(dataDir)
	r := chi.NewRouter()
	r.Get("/api/christmas", h.Status)
	r.Get("/api/christmas/{filename}", h.Serve)
	return r, dir
}

func TestChristmasServesAllowlistedHostFiles(t *testing.T) {
	handler, dir := setupChristmas(t)
	payload := []byte("RIFF....WEBP")
	if err := os.WriteFile(filepath.Join(dir, "eve.webp"), payload, 0644); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/christmas/eve.webp", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("Content-Type") != "image/webp" {
		t.Fatalf("content type %q", rec.Header().Get("Content-Type"))
	}
	if rec.Body.String() != string(payload) {
		t.Fatalf("body %q", rec.Body.String())
	}
}

func TestChristmasMissingFileIsNotFound(t *testing.T) {
	handler, _ := setupChristmas(t)
	req := httptest.NewRequest(http.MethodGet, "/api/christmas/day.webp", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status %d", rec.Code)
	}
}

func TestChristmasRejectsUnknownAndTraversalNames(t *testing.T) {
	handler, dir := setupChristmas(t)
	if err := os.WriteFile(filepath.Join(dir, "secret.webp"), []byte("nope"), 0644); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/api/christmas/secret.webp",
		"/api/christmas/../eve.webp",
		"/api/christmas/eve.webp/../../secret.webp",
	} {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Fatalf("%s status %d", path, rec.Code)
		}
	}
}

func TestChristmasStatusReportsPresentFiles(t *testing.T) {
	handler, dir := setupChristmas(t)
	if err := os.WriteFile(filepath.Join(dir, "sprites.webp"), []byte("sprite"), 0644); err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/christmas", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	var body struct {
		Eve     bool            `json:"eve"`
		Sprites bool            `json:"sprites"`
		Files   map[string]bool `json:"files"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Eve || !body.Sprites || !body.Files["sprites.webp"] {
		t.Fatalf("status %+v", body)
	}
}
