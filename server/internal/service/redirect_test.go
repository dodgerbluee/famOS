package service

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestKeysStayBehindOnRedirects(t *testing.T) {
	var got []string
	record := func(w http.ResponseWriter, r *http.Request) { got = append(got, r.Header.Get("X-Api-Key")) }
	other := httptest.NewServer(http.HandlerFunc(record))
	defer other.Close()
	mux := http.NewServeMux()
	mux.HandleFunc("/away", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, other.URL, http.StatusFound) })
	mux.HandleFunc("/moved", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/here", http.StatusFound) })
	mux.HandleFunc("/here", record)
	server := httptest.NewServer(mux)
	defer server.Close()

	for name, client := range map[string]*http.Client{"Immich": NewImmichService(nil).client, "Seerr": NewSeerrService(nil).client} {
		got = nil
		for _, path := range []string{"/away", "/moved"} {
			req, _ := http.NewRequest("GET", server.URL+path, nil)
			req.Header.Set("X-Api-Key", "secret")
			resp, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
		}
		if len(got) != 2 || got[0] != "" || got[1] != "secret" {
			t.Errorf("%s sent %q to another server and to its own", name, got)
		}
	}
}
