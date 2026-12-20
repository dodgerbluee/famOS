package api

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"regexp"
	"strings"
	"sync"
	"time"
)

type smartMarker struct {
	Room   string `json:"room"`
	Scene  string `json:"scene"`
	Volume string `json:"volume"`
	Kind   string `json:"kind"`
	Camera string `json:"camera"`
	Sound  string `json:"sound"`
	Light  string `json:"light"`
	Shared bool   `json:"shared"`
}

func readMarker(bindings map[string]string, key string, kiosk bool) (smartMarker, bool) {
	var m smartMarker
	if !strings.HasPrefix(key, "marker:") || json.Unmarshal([]byte(bindings[key]), &m) != nil || kiosk && !m.Shared {
		return smartMarker{}, false
	}
	return m, true
}

func linkedSound(bindings map[string]string, id string, kiosk bool) bool {
	for key := range bindings {
		if m, ok := readMarker(bindings, key, kiosk); ok && m.Kind == "sound" && m.valid() && (m.Sound == id || m.Light == id) {
			return true
		}
	}
	return false
}

var markerKey = regexp.MustCompile(`^marker:[a-zA-Z0-9_-]{1,80}$`)
var soundID = regexp.MustCompile(`^(media_player|switch)\.[a-z0-9_]+$`)
var lampID = regexp.MustCompile(`^(light|switch)\.[a-z0-9_]+$`)

func (m smartMarker) valid() bool {
	if m.Kind == "sound" {
		return (m.Volume == "" || volumeIDPattern.MatchString(m.Volume)) && m.Sound != m.Light && (m.Sound == "" || soundID.MatchString(m.Sound)) && (m.Light == "" || lampID.MatchString(m.Light))
	}
	return (m.Kind == "camera" || m.Kind == "nanit") && cameraID.MatchString(m.Camera)
}

var cameraID = regexp.MustCompile(`^camera\.[a-z0-9_]+$`)

// Resolve the entity from the family's saved marker. The client never receives a HA URL or token.
func (c smartConnection) camera(w http.ResponseWriter, r *http.Request, bindings map[string]string, kiosk bool, streams *sync.Map) {
	m, ok := readMarker(bindings, r.URL.Query().Get("marker"), kiosk)
	if !ok || (m.Kind != "camera" && m.Kind != "nanit") || !cameraID.MatchString(m.Camera) || c.Token == "" || bindings["hide:"+m.Camera] == "1" || kiosk && bindings["admin:"+m.Camera] == "1" {
		writeError(w, 403, "Camera access denied")
		return
	}
	if r.URL.Query().Has("hls") {
		c.hls(w, r, m.Camera, streams)
		return
	}
	path := "camera_proxy/"
	stream := r.URL.Query().Get("stream") == "1"
	client := *smartClient
	if stream {
		path = "camera_proxy_stream/"
		// Renew authorization before the server's 60s write timeout.
		client.Timeout = 50 * time.Second
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.URL+"/api/"+path+m.Camera, nil)
	unavailable := func() { writeError(w, 502, "Camera unavailable") }
	if err != nil {
		unavailable()
		return
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	res, err := client.Do(req)
	if err != nil {
		unavailable()
		return
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		unavailable()
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	if !stream {
		frame, kind := cameraFrame(res.Body)
		if frame == nil {
			unavailable()
			return
		}
		w.Header().Set("Content-Type", kind)
		w.Write(frame)
		return
	}
	typ, params, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || typ != "multipart/x-mixed-replace" || params["boundary"] == "" {
		unavailable()
		return
	}
	reader := multipart.NewReader(res.Body, params["boundary"])
	writer := multipart.NewWriter(w)
	w.Header().Set("X-Accel-Buffering", "no")
	for first := true; ; first = false {
		part, err := reader.NextPart()
		if err != nil {
			if first {
				unavailable()
			}
			return
		}
		frame, kind := cameraFrame(part)
		if frame == nil {
			if first {
				unavailable()
			}
			return
		}
		if first {
			w.Header().Set("Content-Type", "multipart/x-mixed-replace; boundary="+writer.Boundary())
			defer writer.Close()
		}
		dst, err := writer.CreatePart(textproto.MIMEHeader{"Content-Type": {kind}})
		if err != nil {
			return
		}
		if _, err = dst.Write(frame); err != nil {
			return
		}
		if f, ok := w.(http.Flusher); ok {
			f.Flush()
		}
	}
}

func cameraFrame(r io.Reader) ([]byte, string) {
	const limit = 8 << 20
	frame, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil || len(frame) > limit {
		return nil, ""
	}
	switch kind := http.DetectContentType(frame); kind {
	case "image/jpeg", "image/png", "image/webp":
		return frame, kind
	}
	return nil, ""
}
