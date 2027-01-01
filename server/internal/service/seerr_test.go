package service

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

func TestSeerrRequestTotalAndLegacyFallback(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		t.Run(fmt.Sprintf("legacy=%t", legacy), func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.URL.Path == "/api/v1/request/count" && !legacy:
					fmt.Fprint(w, `{"total":14,"approved":9}`)
				case r.URL.Path == "/api/v1/request/count":
					http.NotFound(w, r)
				case r.URL.Path == "/api/v1/request" && r.URL.Query().Get("filter") == "pending":
					fmt.Fprint(w, `{"pageInfo":{"results":2},"results":[]}`)
				case r.URL.Path == "/api/v1/request" && r.URL.Query().Get("filter") == "approved" && legacy:
					fmt.Fprint(w, `{"pageInfo":{"results":9},"results":[]}`)
				default:
					t.Errorf("unexpected request: %s", r.URL)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			database, err := db.New(":memory:")
			if err != nil {
				t.Fatal(err)
			}
			defer database.Close()
			if err := database.Migrate(); err != nil {
				t.Fatal(err)
			}
			if _, err := database.Exec(`INSERT INTO app_settings(key, value) VALUES ('seerr_url', ?)`, server.URL); err != nil {
				t.Fatal(err)
			}
			status, err := NewSeerrService(database).GetRequests(context.Background())
			if err != nil {
				t.Fatal(err)
			}
			if status.Pending != 2 || status.Approved != 9 {
				t.Fatalf("unexpected request totals: %+v", status)
			}
			if legacy {
				if status.Total != nil {
					t.Fatalf("legacy server reported a total: %v", *status.Total)
				}
			} else if status.Total == nil || *status.Total != 14 {
				t.Fatalf("seerr total missing or incorrect: %+v", status)
			}
		})
	}
}
