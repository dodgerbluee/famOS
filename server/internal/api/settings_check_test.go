package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestAServiceIsTestedWithoutSavingIt(t *testing.T) {
	var asked atomic.Int32
	seerr := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if r.Header.Get("X-Api-Key") != "typed-key" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		w.Write([]byte(`{"pageInfo":{"results":0},"results":[]}`))
	}))
	defer seerr.Close()

	database, call := household(t)
	test := func(body, want, what string) {
		t.Helper()
		rec := call("dad", "POST", "/api/settings/seerr/test", body)
		if !strings.Contains(rec.Body.String(), want) {
			t.Fatalf("%s: %d %s, want %s", what, rec.Code, rec.Body, want)
		}
	}
	test(`{"seerr_url":"`+seerr.URL+`","seerr_api_key":"typed-key"}`, `"ok":true`, "typed values")
	test(`{"seerr_url":"`+seerr.URL+`","seerr_api_key":"wrong"}`, `"ok":false`, "a wrong key")

	var saved int
	database.QueryRow(`SELECT COUNT(*) FROM app_settings WHERE key LIKE 'seerr%'`).Scan(&saved)
	if saved != 0 {
		t.Fatal("testing saved the values")
	}

	expect(t, call("dad", "PUT", "/api/settings", `{"seerr_url":"http://127.0.0.1:1","seerr_api_key":"typed-key"}`), 200, "save")
	before := asked.Load()
	expect(t, call("dad", "POST", "/api/settings/seerr/test", `{"seerr_url":"`+seerr.URL+`"}`), 400, "the saved key goes to another server")
	expect(t, call("dad", "POST", "/api/settings/seerr/test", `{"seerr_url":"`+seerr.URL+`","seerr_api_key":"********"}`), 400, "the masked key goes to another server")
	expect(t, call("sam", "POST", "/api/settings/seerr/test", `{"seerr_url":"`+seerr.URL+`","seerr_api_key":"typed-key"}`), 403, "a kid tests a service")
	expect(t, call("dad", "POST", "/api/settings/nothing/test", `{}`), 404, "an unknown service")
	if asked.Load() != before {
		t.Fatal("a refused test still asked the server")
	}
}
