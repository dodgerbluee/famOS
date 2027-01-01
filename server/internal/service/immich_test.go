package service

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

// The proxy asks with the family's key, so it may only reach photos in the album.
func TestOnlyAlbumPhotosAreFetched(t *testing.T) {
	var mu sync.Mutex
	var asked []string
	kind := "image/jpeg"
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/search/metadata" {
			json.NewEncoder(w).Encode(map[string]any{"assets": map[string]any{"items": []map[string]any{{"id": "photo-1"}}}})
			return
		}
		mu.Lock()
		asked = append(asked, r.URL.RequestURI())
		mu.Unlock()
		w.Header().Set("Content-Type", kind)
		io.WriteString(w, "picture")
	}))
	defer fake.Close()

	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	svc := NewImmichService(database)
	if _, err := svc.CreateSource("source", "Album", fake.URL, "key", "album", true); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"random?count=250", "../users", "photo-2", ""} {
		if _, _, err := svc.ProxyAsset(context.Background(), "source", id, "preview"); !errors.Is(err, ErrImmichPhotoNotFound) {
			t.Errorf("%q: got %v", id, err)
		}
		if _, err := svc.ProxyMotion(context.Background(), "source", id, ""); !errors.Is(err, ErrImmichMotionNotFound) {
			t.Errorf("clip %q: got %v", id, err)
		}
	}
	if len(asked) != 0 {
		t.Fatalf("other addresses were asked: %v", asked)
	}
	body, _, err := svc.ProxyAsset(context.Background(), "source", "photo-1", "preview")
	if err != nil {
		t.Fatal(err)
	}
	body.Close()
	kind = "application/json"
	if _, _, err := svc.ProxyAsset(context.Background(), "source", "photo-1", "preview"); err == nil {
		t.Error("an answer that is no picture was passed on")
	}
}
