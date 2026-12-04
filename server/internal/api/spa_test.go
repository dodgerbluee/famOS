package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSPAFallbackSkipsMissingAssets(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<title>Horizon</title>"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "Cameras-new.js"), []byte("export {}"), 0600); err != nil {
		t.Fatal(err)
	}

	handler := spaHandler(dir)
	for _, tc := range []struct {
		path, contentType, cache string
		status                   int
	}{
		{"/cameras", "text/html", "no-cache", http.StatusOK},
		{"/assets/Cameras-old.js", "text/plain", "no-cache", http.StatusNotFound},
		{"/assets/Cameras-new.js", "text/javascript", "public, max-age=31536000, immutable", http.StatusOK},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tc.path, nil))
		if rec.Code != tc.status || !strings.HasPrefix(rec.Header().Get("Content-Type"), tc.contentType) || rec.Header().Get("Cache-Control") != tc.cache {
			t.Errorf("%s returned %d, content type %q, cache %q", tc.path, rec.Code, rec.Header().Get("Content-Type"), rec.Header().Get("Cache-Control"))
		}
	}
}
