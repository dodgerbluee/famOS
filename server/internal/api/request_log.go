package api

import (
	"fmt"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/go-chi/chi/v5/middleware"
)

// requestLog logs requests without what follows the question mark: a sign-in
// code or a screen's pairing secret can be in there.
type requestLog struct{}

func (requestLog) NewLogEntry(r *http.Request) middleware.LogEntry {
	return requestEntry{method: r.Method, path: withoutInvite(r.URL.EscapedPath()), from: r.RemoteAddr}
}

type requestEntry struct{ method, path, from string }

func (e requestEntry) Write(status, bytes int, _ http.Header, elapsed time.Duration, _ any) {
	log := slog.Debug
	if status >= http.StatusInternalServerError {
		log = slog.Warn
	}
	log(fmt.Sprintf("%s %s: %d", e.method, e.path, status), "ms", elapsed.Milliseconds(), "bytes", bytes, "from", e.from)
}

func (e requestEntry) Panic(v any, _ []byte) {
	slog.Error(fmt.Sprintf("%s %s crashed", e.method, e.path), "problem", fmt.Sprint(v), "stack", string(debug.Stack()))
}

// withoutInvite leaves out what makes an invite work.
func withoutInvite(path string) string {
	if strings.HasPrefix(path, "/join/") {
		return "/join/…"
	}
	return path
}
