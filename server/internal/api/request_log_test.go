package api

import (
	"bytes"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5/middleware"
)

func TestTheLogHasNoSecrets(t *testing.T) {
	var out bytes.Buffer
	logged := middleware.RequestLogger(pathLogger{&middleware.DefaultLogFormatter{Logger: log.New(&out, "", 0), NoColor: true}})
	seen := ""
	logged(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = r.URL.Query().Get("secret") })).
		ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/kiosks/pending/abc?secret=hush", nil))
	if seen != "hush" {
		t.Error("the page itself lost its query")
	}
	if strings.Contains(out.String(), "hush") || !strings.Contains(out.String(), "/api/kiosks/pending/abc") {
		t.Errorf("logged %q", out.String())
	}
}
