package frigate

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAClipIsFetchedOnceAndOnlyForAnEvent(t *testing.T) {
	asked := 0
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		if r.URL.Path == "/api/events/1.a/clip.mp4" {
			w.Header().Set("Content-Type", "video/mp4")
			io.WriteString(w, "recording")
			return
		}
		io.WriteString(w, "{}")
	}))
	defer fake.Close()
	c := NewClient(fake.URL)
	ctx := context.Background()
	if _, err := c.GetEventClip(ctx, "../config"); !errors.Is(err, ErrUnknownEvent) || asked != 0 {
		t.Fatalf("asked for another address: %v", err)
	}
	for range 2 {
		clip, err := c.GetEventClip(ctx, "1.a")
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := io.ReadAll(clip.Reader()); string(got) != "recording" {
			t.Fatalf("clip %q", got)
		}
	}
	if asked != 1 {
		t.Errorf("fetched %d times", asked)
	}
	if _, err := c.GetEventClip(ctx, "2.b"); err == nil {
		t.Error("an answer that is no video was passed on")
	}
}
