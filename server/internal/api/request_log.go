package api

import (
	"cmp"
	"fmt"
	"log/slog"
	"net/http"
	"runtime/debug"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5/middleware"
)

// requestLog logs requests without what follows the question mark: a sign-in
// code or a screen's pairing secret can be in there.
type requestLog struct{}

func (requestLog) NewLogEntry(r *http.Request) middleware.LogEntry {
	return &requestEntry{method: r.Method, path: withoutSecrets(r.URL.EscapedPath()), from: r.RemoteAddr}
}

type requestEntry struct{ method, path, from, by string }

// noteWho adds who is signed in to the log of a request.
func noteWho(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if entry, ok := middleware.GetLogEntry(r).(*requestEntry); ok {
			if user := auth.UserFromContext(r.Context()); user != nil {
				entry.by = cmp.Or(user.Username, user.Name)
			}
		}
		next.ServeHTTP(w, r)
	})
}

// Write puts changes and refusals in Admin > Logs. Only looking at something is not
// worth a line there.
func (e *requestEntry) Write(status, bytes int, _ http.Header, elapsed time.Duration, _ any) {
	log := slog.Debug
	looks := e.method == http.MethodGet || e.method == http.MethodHead || e.method == http.MethodOptions
	switch {
	case status >= http.StatusInternalServerError:
		log = slog.Warn
	case e.path == "/api/auth/me": // Every page asks this first, also before anyone signs in.
	case !looks || (status >= http.StatusBadRequest && strings.HasPrefix(e.path, "/api/")):
		log = slog.Info
	}
	details := []any{"ms", elapsed.Milliseconds(), "bytes", bytes, "from", e.from}
	if e.by != "" {
		details = append([]any{"by", e.by}, details...)
	}
	log(fmt.Sprintf("%s %s: %d", e.method, e.path, status), details...)
}

func (e *requestEntry) Panic(v any, _ []byte) {
	slog.Error(fmt.Sprintf("%s %s crashed", e.method, e.path), "problem", fmt.Sprint(v), "stack", string(debug.Stack()))
}

// withoutSecrets leaves out what makes an invite work or pairs a wall screen.
func withoutSecrets(path string) string {
	for _, secret := range []string{"/join/", "/kiosk/pair/", "/kiosk/approve/", "/api/kiosks/pending/"} {
		if strings.HasPrefix(path, secret) {
			return secret + "…"
		}
	}
	return path
}
