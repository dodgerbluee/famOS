package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAdultsApproveMediaRequests(t *testing.T) {
	waiting := true
	var asked []string
	seerr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Api-Key") != "key" {
			t.Errorf("%s came without the key", r.URL)
		}
		switch {
		case r.Method == http.MethodPost:
			asked = append(asked, r.URL.Path)
			switch r.URL.Path {
			case "/api/v1/request/7/approve":
				waiting = false
				fmt.Fprint(w, `{"id":7,"status":2}`)
			case "/api/v1/request/8/approve":
				w.WriteHeader(http.StatusConflict)
			case "/api/v1/request/9/approve":
				w.WriteHeader(http.StatusForbidden)
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		case r.URL.Path == "/api/v1/request/count":
			fmt.Fprint(w, `{"total":1,"approved":0}`)
		case r.URL.Path == "/api/v1/movie/1":
			fmt.Fprint(w, `{"title":"Paddington"}`)
		case waiting:
			fmt.Fprint(w, `{"pageInfo":{"results":1},"results":[{"id":7,"type":"movie","media":{"tmdbId":1},"requestedBy":{"displayName":"Sam"}}]}`)
		default:
			fmt.Fprint(w, `{"pageInfo":{"results":0},"results":[]}`)
		}
	}))
	defer seerr.Close()

	_, call := household(t)
	expect(t, call("mom", "POST", "/api/seerr/requests/7/approve", "{}"), 404, "approve before it is set up")
	expect(t, call("mom", "PUT", "/api/settings", fmt.Sprintf(`{"seerr_url":%q,"seerr_api_key":"key"}`, seerr.URL)), 200, "connect")
	if body := call("mom", "GET", "/api/seerr/requests", "").Body.String(); !strings.Contains(body, `"id":7,"title":"Paddington"`) {
		t.Fatalf("waiting: %s", body)
	}

	expect(t, call("sam", "POST", "/api/seerr/requests/7/approve", "{}"), 403, "a kid approves")
	expect(t, call("wall", "POST", "/api/seerr/requests/7/approve", "{}"), 403, "a kiosk approves")
	expect(t, call("mom", "POST", "/api/seerr/requests/x/approve", "{}"), 400, "approve nonsense")
	if len(asked) != 0 {
		t.Fatalf("reached the media server: %v", asked)
	}
	expect(t, call("mom", "POST", "/api/seerr/requests/8/approve", "{}"), 409, "already answered")
	expect(t, call("mom", "POST", "/api/seerr/requests/9/approve", "{}"), 503, "the key may not approve")
	expect(t, call("mom", "POST", "/api/seerr/requests/10/approve", "{}"), 404, "removed")
	expect(t, call("dad", "POST", "/api/seerr/requests/7/approve", "{}"), 200, "a parent approves")
	if body := call("mom", "GET", "/api/seerr/requests", "").Body.String(); !strings.Contains(body, `"pending":0`) {
		t.Errorf("still waiting right after: %s", body)
	}
}
