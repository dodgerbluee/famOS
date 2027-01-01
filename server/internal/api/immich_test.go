package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

func TestImmichScreensaverMotion(t *testing.T) {
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("x-api-key") != "album-key" {
			t.Error("missing configured Immich credential")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/search/metadata":
			io.WriteString(w, `{"assets":{"items":[{"id":"live","livePhotoVideoId":"clip"},{"id":"still","livePhotoVideoId":null}]}}`)
		case "/api/assets/clip/video/playback":
			if r.Header.Get("Range") != "bytes=0-3" {
				t.Error("missing browser byte range")
			}
			w.Header().Set("Content-Type", "video/mp4")
			w.Header().Set("Content-Range", "bytes 0-3/8")
			w.Header().Set("Accept-Ranges", "bytes")
			w.WriteHeader(http.StatusPartialContent)
			io.WriteString(w, "clip")
		default:
			t.Errorf("unexpected Immich request %s", r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer upstream.Close()

	svc := service.NewImmichService(database)
	if _, err := svc.CreateSource("source", "Family", upstream.URL, "album-key", "album", true); err != nil {
		t.Fatal(err)
	}
	handler := NewImmichHandler(svc, nil)
	router := chi.NewRouter()
	router.Get("/album", handler.GetAlbum)
	router.Get("/assets/{id}/motion", handler.ProxyMotion)
	get := func(path string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Header.Set("Range", "bytes=0-3")
		router.ServeHTTP(w, r)
		return w
	}

	album := get("/album")
	if album.Code != http.StatusOK || strings.Count(album.Body.String(), `"hasMotion":true`) != 1 || strings.Contains(album.Body.String(), "clip") {
		t.Fatalf("unexpected album payload %d %s", album.Code, album.Body)
	}
	video := get("/assets/live/motion?source=source")
	if video.Code != http.StatusPartialContent || video.Header().Get("Content-Range") != "bytes 0-3/8" || video.Body.String() != "clip" {
		t.Fatalf("unexpected clip response %d %v %s", video.Code, video.Header(), video.Body)
	}
	for _, id := range []string{"still", "clip"} {
		if resp := get("/assets/" + id + "/motion?source=source"); resp.Code != http.StatusNotFound {
			t.Errorf("expected missing motion for %s, got %d", id, resp.Code)
		}
	}
}
