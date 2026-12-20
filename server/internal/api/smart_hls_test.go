package api

import (
	"github.com/gorilla/websocket"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestCameraHLS(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/websocket":
			ws, err := (&websocket.Upgrader{}).Upgrade(w, r, nil)
			if err != nil {
				t.Error(err)
				return
			}
			defer ws.Close()
			ws.WriteJSON(map[string]string{"type": "auth_required"})
			var auth map[string]string
			if ws.ReadJSON(&auth) != nil || auth["access_token"] != "secret" {
				t.Error("auth")
				return
			}
			ws.WriteJSON(map[string]string{"type": "auth_ok"})
			var cmd map[string]any
			if ws.ReadJSON(&cmd) != nil || cmd["entity_id"] != "camera.den" || cmd["type"] != "camera/stream" {
				t.Error("entity")
				return
			}
			ws.WriteJSON(map[string]any{"success": true, "result": map[string]string{"url": "/api/hls/private/master_playlist.m3u8"}})
		case "/api/hls/private/playlist.m3u8":
			if r.URL.RawQuery != "_HLS_msn=2" {
				t.Error("unexpected parameters")
			}
			w.Write([]byte("#EXTM3U\n#EXT-X-MAP:URI=\"init.mp4\"\n#EXT-X-PART:DURATION=1,URI=\"./segment/2.1.m4s\"\n./segment/2.m4s\n"))
		case "/api/hls/private/segment/2.m4s":
			w.Write([]byte("media"))
		default:
			t.Error("unexpected upstream request")
		}
	}))
	defer upstream.Close()
	c := smartConnection{URL: upstream.URL, Token: "secret"}
	bindings := map[string]string{"marker:cam": `{"kind":"nanit","camera":"camera.den","shared":true}`}
	var streams sync.Map
	get := func(path string, status int) string {
		w := httptest.NewRecorder()
		c.camera(w, httptest.NewRequest("GET", "/api/smart/camera?marker=marker%3Acam&hls="+path, nil), bindings, true, &streams)
		if w.Code != status {
			t.Fatalf("status %d", w.Code)
		}
		return w.Body.String()
	}
	get("../settings", 400)
	body := get("playlist.m3u8&_HLS_msn=2&_HLS_part=bad", 200)
	if strings.Count(body, "/api/smart/camera?marker=marker%3Acam&hls=") != 3 || strings.Contains(body, "private") || get("segment/2.m4s", 200) != "media" {
		t.Fatal("video proxy")
	}
	bindings["admin:camera.den"] = "1"
	get("segment/2.m4s", 403)
	if rewritePlaylist("#EXTM3U\nhttps://example.org/media", "marker:cam") != "" {
		t.Fatal("accepted external media")
	}
}
