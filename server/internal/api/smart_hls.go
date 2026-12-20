package api

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Only HA can select the stream directory. Keep its bearer URL on the server.
var hlsPath = regexp.MustCompile(`^/api/hls/[a-zA-Z0-9_-]+/(master_)?playlist\.m3u8$`)
var hlsFile = regexp.MustCompile(`^(playlist\.m3u8|init\.mp4|segment/[0-9]+(\.[0-9]+)?\.m4s)$`)
var hlsURI = regexp.MustCompile(`URI="([^"]*)"`)

func (c smartConnection) streamDirectory(ctx context.Context, camera string) string {
	conn, resp, err := websocket.DefaultDialer.DialContext(ctx, "ws"+strings.TrimPrefix(c.URL, "http")+"/api/websocket", nil)
	if err != nil {
		if resp != nil {
			resp.Body.Close()
		}
		return ""
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetReadDeadline(deadline)
	conn.SetWriteDeadline(deadline)
	conn.SetReadLimit(65536)
	var msg struct {
		Type    string
		Success bool
		Result  struct{ URL string }
	}
	if conn.ReadJSON(&msg) != nil || msg.Type != "auth_required" ||
		conn.WriteJSON(map[string]string{"type": "auth", "access_token": c.Token}) != nil ||
		conn.ReadJSON(&msg) != nil || msg.Type != "auth_ok" ||
		conn.WriteJSON(map[string]any{"id": 1, "type": "camera/stream", "entity_id": camera}) != nil ||
		conn.ReadJSON(&msg) != nil || !msg.Success || !hlsPath.MatchString(msg.Result.URL) {
		return ""
	}
	return msg.Result.URL[:strings.LastIndex(msg.Result.URL, "/")+1]
}

type cameraStream struct {
	sync.Mutex
	directory string
	used      time.Time
}

func rewritePlaylist(body, marker string) string {
	if !strings.HasPrefix(body, "#EXTM3U\n") {
		return ""
	}
	local := func(file string) string {
		file = strings.TrimPrefix(file, "./")
		if !hlsFile.MatchString(file) || file == "playlist.m3u8" {
			return ""
		}
		return "/api/smart/camera?marker=" + url.QueryEscape(marker) + "&hls=" + file
	}
	lines := strings.Split(body, "\n")
	for i, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		if !strings.HasPrefix(line, "#") {
			lines[i] = local(line)
			if lines[i] == "" {
				return ""
			}
		} else if strings.Contains(line, "URI") {
			match := hlsURI.FindStringSubmatch(line)
			if len(match) != 2 || local(match[1]) == "" || strings.Count(line, "URI") != 1 {
				return ""
			}
			lines[i] = strings.Replace(line, match[0], `URI="`+local(match[1])+`"`, 1)
		}
	}
	return strings.Join(lines, "\n")
}

func (c smartConnection) hls(w http.ResponseWriter, r *http.Request, camera string, streams *sync.Map) {
	q := r.URL.Query()
	file := q.Get("hls")
	if !hlsFile.MatchString(file) {
		writeError(w, 400, "Invalid video path")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	fail := func() { writeError(w, 502, "Home Assistant video unavailable") }
	value, _ := streams.LoadOrStore(camera, &cameraStream{})
	stream := value.(*cameraStream)
	stream.Lock()
	if time.Since(stream.used) > time.Minute || stream.directory == "" {
		stream.directory = c.streamDirectory(ctx, camera)
	}
	dir := stream.directory
	stream.used = time.Now()
	stream.Unlock()
	if dir == "" {
		fail()
		return
	}
	req, err := http.NewRequestWithContext(ctx, "GET", c.URL+dir+file, nil)
	if err != nil {
		fail()
		return
	}
	// Forward only bounded low-latency playlist parameters so the player can
	// wait for the next part instead of continuously reloading the same list.
	if file == "playlist.m3u8" {
		params := url.Values{}
		for _, key := range []string{"_HLS_msn", "_HLS_part"} {
			if v := q.Get(key); len(v) > 0 && len(v) <= 12 && strings.Trim(v, "0123456789") == "" {
				params.Set(key, v)
			}
		}
		req.URL.RawQuery = params.Encode()
	}
	client := *smartClient
	client.Timeout = 20 * time.Second
	res, err := client.Do(req)
	if err != nil {
		fail()
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		if file == "playlist.m3u8" {
			streams.CompareAndDelete(camera, stream)
		}
		fail()
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if file == "playlist.m3u8" {
		data, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
		playlist := rewritePlaylist(string(data), q.Get("marker"))
		if err != nil || len(data) >= 1<<20 || playlist == "" {
			fail()
			return
		}
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		io.WriteString(w, playlist)
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	io.Copy(w, io.LimitReader(res.Body, 32<<20))
}
