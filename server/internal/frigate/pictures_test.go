package frigate

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
)

func TestPicturesComeOnlyFromKnownCamerasAndEvents(t *testing.T) {
	var asked []string
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/config" && r.URL.RawQuery == "" {
			io.WriteString(w, twoCameraConfig)
			return
		}
		asked = append(asked, r.URL.RequestURI())
		if r.URL.Path == "/api/girls/latest.jpg" {
			io.WriteString(w, "{}")
			return
		}
		w.Header().Set("Content-Type", "image/jpeg")
		io.WriteString(w, "picture")
	}))
	defer fake.Close()
	c := NewClient(fake.URL)
	ctx := context.Background()

	for _, name := range []string{"config?", "../config", "garage", "boys/../config", ""} {
		if _, _, err := c.GetSnapshot(ctx, name, 0); !errors.Is(err, ErrUnknownCamera) {
			t.Errorf("camera %q: got %v", name, err)
		}
	}
	for _, id := range []string{"..", "x/../../config?", "a?b", "a..b", ""} {
		if _, _, err := c.GetEventThumbnail(ctx, id); !errors.Is(err, ErrUnknownEvent) {
			t.Errorf("event %q: got %v", id, err)
		}
	}
	if len(asked) != 0 {
		t.Fatalf("other addresses were asked: %v", asked)
	}
	if _, _, err := c.GetSnapshot(ctx, "boys", 360); err != nil {
		t.Error(err)
	}
	if _, _, err := c.GetEventThumbnail(ctx, "1718987129.308396-fqk5ka"); err != nil {
		t.Error(err)
	}
	if _, _, err := c.GetSnapshot(ctx, "girls", 360); err == nil {
		t.Error("an answer that is no picture was passed on")
	}
	want := []string{"/api/boys/latest.jpg?h=360", "/api/events/1718987129.308396-fqk5ka/thumbnail.jpg", "/api/girls/latest.jpg?h=360"}
	if !slices.Equal(asked, want) {
		t.Errorf("asked %v", asked)
	}
}
