package frigate

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTheProxySecretGoesOnlyToFrigate(t *testing.T) {
	leaked := false
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		leaked = leaked || r.Header.Get("X-Proxy-Secret") != ""
		w.Header().Set("Content-Type", "image/jpeg")
		io.WriteString(w, "picture")
	}))
	defer other.Close()
	locked := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Header.Get("X-Proxy-Secret") != "right":
			w.WriteHeader(http.StatusUnauthorized)
		case r.URL.Path == "/api/config":
			io.WriteString(w, twoCameraConfig)
		case r.URL.Path == "/api/boys/latest.jpg":
			http.Redirect(w, r, other.URL+"/picture", http.StatusFound)
		}
	}))
	defer locked.Close()

	ctx := context.Background()
	c := NewClient("")
	for _, secret := range []string{"", "wrong"} {
		c.Configure(locked.URL, "", "", secret)
		if c.Available(ctx) {
			t.Errorf("secret %q was accepted", secret)
		}
	}
	c.Configure(locked.URL, "", "", "right")
	if cameras, err := c.ListCameras(ctx); !c.Available(ctx) || err != nil || len(cameras) == 0 {
		t.Fatalf("cameras %v: %v", cameras, err)
	}
	if _, _, err := c.GetSnapshot(ctx, "boys", 0); err != nil {
		t.Fatal(err)
	}
	if leaked {
		t.Error("the secret went to the server that Frigate pointed to")
	}
	if got := c.pinned().StreamHeader().Get("X-Proxy-Secret"); got != "right" {
		t.Errorf("a live stream sends %q", got)
	}
}
