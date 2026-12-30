package api

import (
	"net/http"

	"github.com/go-chi/chi/v5/middleware"
)

// pathLogger logs requests without what follows the question mark: a sign-in
// code or a screen's pairing secret can be in there.
type pathLogger struct{ middleware.LogFormatter }

func (l pathLogger) NewLogEntry(r *http.Request) middleware.LogEntry {
	shown := *r
	shown.RequestURI = r.URL.EscapedPath()
	return l.LogFormatter.NewLogEntry(&shown)
}
