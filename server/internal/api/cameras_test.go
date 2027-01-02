package api

import (
	"strings"
	"testing"
)

func TestWithoutFrigateThereAreNoCamerasRatherThanAnError(t *testing.T) {
	_, call := household(t)
	for _, path := range []string{"/api/cameras", "/api/cameras/events"} {
		rec := call("dad", "GET", path, "")
		expect(t, rec, 200, path)
		if got := strings.TrimSpace(rec.Body.String()); got != "[]" {
			t.Errorf("%s: %s", path, got)
		}
	}
}
