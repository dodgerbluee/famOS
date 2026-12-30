package api

import (
	"os"
	"strings"
	"testing"
)

// With Docker Compose, nginx serves the pages instead of this server.
func TestNginxSendsTheSameSecurityHeaders(t *testing.T) {
	router, _ := buildTestRouter(t)
	sent := send(router, "GET", "/api/setup/status", "", "").Header()
	file, err := os.ReadFile("../../../web/security-headers.conf")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"X-Content-Type-Options", "Referrer-Policy", "X-Frame-Options", "Content-Security-Policy"} {
		if line := "add_header " + name + ` "` + sent.Get(name) + `" always;`; !strings.Contains(string(file), line) {
			t.Errorf("security-headers.conf lacks: %s", line)
		}
	}
	site, _ := os.ReadFile("../../../web/nginx.conf")
	if strings.Count(string(site), "include /etc/nginx/security-headers.conf;") != 2 {
		t.Error("nginx.conf must include the headers for pages and for assets")
	}
}
