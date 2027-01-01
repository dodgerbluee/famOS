package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/go-chi/chi/v5"
	"github.com/gorilla/websocket"
)

func StreamProxy(client *frigate.Client, sessionIsActive func(*http.Request) bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		cameraName := chi.URLParam(r, "name")

		values, err := url.ParseQuery(r.URL.RawQuery)
		selected, supplied := values["src"]
		if err != nil || (supplied && (len(selected) != 1 || selected[0] == "")) {
			http.Error(w, "invalid stream selection", http.StatusBadRequest)
			return
		}
		source := ""
		if supplied {
			source = selected[0]
		}
		route, err := client.ResolveStream(r.Context(), cameraName, source)
		if err != nil {
			if errors.Is(err, frigate.ErrUnknownCamera) || errors.Is(err, frigate.ErrSourceNotAllowed) {
				http.Error(w, "camera stream not found", http.StatusNotFound)
			} else {
				http.Error(w, "camera stream unavailable", http.StatusBadGateway)
			}
			return
		}
		alternate := route.Source != cameraName

		clientConn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			logs.Warnf("stream: upgrade failed: %v", err)
			return
		}
		defer clientConn.Close()

		ctx, cancel := context.WithCancel(r.Context())
		defer cancel()
		upstreamCtx, stopDial := context.WithTimeout(ctx, 8*time.Second)
		defer stopDial()
		type frame struct {
			kind int
			data []byte
		}
		incoming := make(chan frame, 16)
		clientConn.SetReadLimit(64 << 10)
		go func() {
			defer cancel()
			for {
				kind, data, err := clientConn.ReadMessage()
				if err != nil {
					return
				}
				if alternate {
					// This endpoint variant is MSE-only. The server owns the
					// upstream src; no browser-supplied source fields transit.
					var msg struct {
						Type  string `json:"type"`
						Value string `json:"value"`
					}
					if kind != websocket.TextMessage || len(data) > 2048 || json.Unmarshal(data, &msg) != nil || msg.Type != "mse" || len(msg.Value) > 512 {
						return
					}
					data, _ = json.Marshal(msg)
				}
				select {
				case incoming <- frame{kind, data}:
				case <-ctx.Done():
					return
				default:
					return
				}
			}
		}()
		ticker := time.NewTicker(2 * time.Second)
		defer ticker.Stop()
		go func() {
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					if !sessionIsActive(r) {
						cancel()
						return
					}
				}
			}
		}()
		backendConn, resp, err := dialGo2rtcContext(upstreamCtx, route.Client, route.WSBase, route.Source)
		stopDial()
		if err != nil {
			status := 0
			if resp != nil {
				status = resp.StatusCode
			}
			logs.Warnf("stream: upstream websocket setup failed (status=%d)", status)
			_ = clientConn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseInternalServerErr, "camera stream unavailable"), time.Now().Add(time.Second))
			return
		}

		defer backendConn.Close()

		go func() {
			defer cancel()
			for {
				kind, data, err := backendConn.ReadMessage()
				if err != nil {
					return
				}
				_ = clientConn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if clientConn.WriteMessage(kind, data) != nil {
					return
				}
			}
		}()
		for {
			select {
			case <-ctx.Done():
				return
			case msg := <-incoming:
				_ = backendConn.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if backendConn.WriteMessage(msg.kind, msg.data) != nil {
					return
				}
			}
		}

	}
}

// go2rtcWSPaths lists where Frigate proxies the go2rtc websocket, newest first.
// Frigate >= 0.17 serves live streams at /live/mse/api/ws and restricts the
// legacy /api/go2rtc proxy to admins, which shows up as a 403 for normal
// sessions. Older releases only have /api/go2rtc/api/ws.
var go2rtcWSPaths = []string{"/live/mse/api/ws", "/api/go2rtc/api/ws"}

// dialGo2rtc opens the go2rtc websocket, trying each known path, and
// re-authenticating once if Frigate rejects the session cookie.
func dialGo2rtc(client *frigate.Client, wsBase, src string) (*websocket.Conn, *http.Response, error) {
	return dialGo2rtcContext(context.Background(), client, wsBase, src)
}

func dialGo2rtcContext(ctx context.Context, client *frigate.Client, wsBase, src string) (*websocket.Conn, *http.Response, error) {
	dialer := websocket.Dialer{
		Jar:              client.CookieJar(),
		HandshakeTimeout: 10 * time.Second,
	}
	header := client.StreamHeader()

	var lastResp *http.Response
	var lastErr error
	for _, path := range go2rtcWSPaths {
		wsURL := wsBase + path + "?src=" + url.QueryEscape(src)

		conn, resp, err := dialer.DialContext(ctx, wsURL, header)
		if err != nil && resp != nil && resp.StatusCode == http.StatusUnauthorized {
			if resp.Body != nil {
				_ = resp.Body.Close()
			}
			if loginErr := client.Login(ctx); loginErr == nil {
				conn, resp, err = dialer.DialContext(ctx, wsURL, header)
			} else {
				err = loginErr
			}
		}
		if err == nil {
			return conn, resp, nil
		}
		if resp != nil && resp.Body != nil {
			_ = resp.Body.Close()
		}

		lastResp, lastErr = resp, err
	}
	return nil, lastResp, lastErr
}
