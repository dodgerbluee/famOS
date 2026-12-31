package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sandershome/server/internal/db"
)

// immichFixture serves a two-photo album, one of them a Live Photo, and fails
// the test on any request that is not the album fetch or a proxy read, so a
// write to Immich other than POST /api/search/metadata cannot slip through.
func immichFixture(t *testing.T) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/search/metadata":
			io.WriteString(w, `{"assets":{"items":[`+
				`{"id":"photo-1","fileCreatedAt":"2024-05-01T10:00:00Z"},`+
				`{"id":"photo-2","fileCreatedAt":"2024-06-02T08:30:00Z","livePhotoVideoId":"clip-2"}]}}`)
		case r.URL.Path == "/api/assets/photo-1/thumbnail" || r.URL.Path == "/api/assets/photo-2/thumbnail":
			w.Header().Set("Content-Type", "image/jpeg")
			io.WriteString(w, "picture")
		case r.URL.Path == "/api/assets/clip-2/video/playback":
			w.Header().Set("Content-Type", "video/mp4")
			io.WriteString(w, "clip")
		default:
			t.Errorf("unexpected Immich request %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
}

type photoReportBody struct {
	ID             string `json:"id"`
	AssetID        string `json:"assetId"`
	SourceName     string `json:"sourceName"`
	PhotoCreatedAt string `json:"photoCreatedAt"`
	Status         string `json:"status"`
}

func TestImmichPhotoReports(t *testing.T) {
	upstream := immichFixture(t)
	defer upstream.Close()

	database, call := household(t)
	if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
		VALUES ('album', 'Family album', ?, 'album-key', 'album-1', 1)`, upstream.URL); err != nil {
		t.Fatal(err)
	}

	// The caller's own name and date are ignored; the album data wins.
	report := func(who, assetID string) *httptest.ResponseRecorder {
		return call(who, "POST", "/api/immich/reports",
			`{"assetId":"`+assetID+`","sourceId":"album","sourceName":"Made up","photoCreatedAt":"1999-01-01T00:00:00Z"}`)
	}

	expect(t, call("", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album"}`),
		http.StatusUnauthorized, "signed-out report")

	// A kiosk and a kid may report the photo on screen.
	created := report("wall", "photo-1")
	expect(t, created, http.StatusCreated, "kiosk reports")
	var first photoReportBody
	json.Unmarshal(created.Body.Bytes(), &first)
	if first.SourceName != "Family album" || first.PhotoCreatedAt != "2024-05-01T10:00:00Z" || first.Status != "pending" {
		t.Fatalf("report did not take the album's own data: %+v", first)
	}

	// A repeated report stays single.
	repeated := report("sam", "photo-1")
	expect(t, repeated, http.StatusOK, "repeat report")
	var again photoReportBody
	json.Unmarshal(repeated.Body.Bytes(), &again)
	if again.ID != first.ID {
		t.Fatalf("repeat report created a second report: %+v", again)
	}

	second := report("sam", "photo-2")
	expect(t, second, http.StatusCreated, "kid reports")
	var secondBody photoReportBody
	json.Unmarshal(second.Body.Bytes(), &secondBody)

	// A photo outside the album, or from an unknown source, is 404.
	expect(t, report("sam", "photo-9"), http.StatusNotFound, "photo outside the album")
	expect(t, call("sam", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"other"}`),
		http.StatusNotFound, "unknown source")

	// Kids and kiosks cannot review; an adult can.
	expect(t, call("sam", "GET", "/api/immich/reports", ""), http.StatusForbidden, "kid lists")
	expect(t, call("wall", "GET", "/api/immich/reports", ""), http.StatusForbidden, "kiosk lists")
	expect(t, call("sam", "POST", "/api/immich/reports/"+first.ID+"/ignore", ""), http.StatusForbidden, "kid ignores")
	expect(t, call("wall", "POST", "/api/immich/reports/"+secondBody.ID+"/remove", ""), http.StatusForbidden, "kiosk removes")
	expect(t, call("mom", "POST", "/api/immich/reports/missing/ignore", ""), http.StatusNotFound, "unknown report")

	// The list is newest first and carries what the review screen shows.
	database.Exec(`UPDATE immich_photo_reports SET reported_at = '2020-01-01 00:00:00' WHERE asset_id = 'photo-1'`)
	listed := call("mom", "GET", "/api/immich/reports", "")
	expect(t, listed, http.StatusOK, "adult lists")
	var reports []photoReportBody
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 2 || reports[0].AssetID != "photo-2" || reports[1].AssetID != "photo-1" {
		t.Fatalf("pending reports are not newest first: %+v", reports)
	}

	// Ignore keeps the photo in the album, and it may be reported again.
	expect(t, call("mom", "POST", "/api/immich/reports/"+first.ID+"/ignore", ""), http.StatusOK, "ignore")
	album := call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album after ignore")
	if !strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("ignore hid the photo from the album: %s", album.Body)
	}
	expect(t, report("sam", "photo-1"), http.StatusCreated, "report an ignored photo again")

	// The Live Photo of the photo to be removed works before it is removed.
	motion := call("mom", "GET", "/api/immich/assets/photo-2/motion?source=album", "")
	expect(t, motion, http.StatusOK, "live photo before removal")

	// Remove hides the photo from the album that was already cached, and from
	// its photo and motion proxies. Other photos stay.
	expect(t, call("mom", "POST", "/api/immich/reports/"+secondBody.ID+"/remove", ""), http.StatusOK, "remove")
	album = call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album after remove")
	if strings.Contains(album.Body.String(), `"id":"photo-2"`) {
		t.Fatalf("remove did not hide the photo from the cached album: %s", album.Body)
	}
	if !strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("remove hid another photo too: %s", album.Body)
	}
	expect(t, call("mom", "GET", "/api/immich/assets/photo-2?source=album", ""), http.StatusNotFound, "removed photo proxy")
	expect(t, call("mom", "GET", "/api/immich/assets/photo-2/motion?source=album", ""), http.StatusNotFound, "removed photo motion")
	expect(t, call("mom", "GET", "/api/immich/assets/photo-1?source=album", ""), http.StatusOK, "kept photo proxy")

	// A second resolution is 404, and the resolved reports leave the list.
	expect(t, call("mom", "POST", "/api/immich/reports/"+secondBody.ID+"/remove", ""), http.StatusNotFound, "resolve twice")
	expect(t, call("mom", "POST", "/api/immich/reports/"+secondBody.ID+"/ignore", ""), http.StatusNotFound, "resolve a removed report")
	listed = call("mom", "GET", "/api/immich/reports", "")
	expect(t, listed, http.StatusOK, "list after resolution")
	reports = nil
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 1 || reports[0].AssetID != "photo-1" {
		t.Fatalf("resolved reports still listed: %+v", reports)
	}

	// Deleting the Immich source also deletes its reports and exclusions.
	expect(t, call("mom", "DELETE", "/api/immich/sources/album", ""), http.StatusOK, "delete source")
	for _, table := range []string{"immich_photo_reports", "immich_photo_exclusions"} {
		var rows int
		if err := database.QueryRow(`SELECT COUNT(*) FROM ` + table).Scan(&rows); err != nil {
			t.Fatal(err)
		}
		if rows != 0 {
			t.Fatalf("%d %s rows kept after the source was deleted", rows, table)
		}
	}
}

func TestMigrateAddsPhotoReportTables(t *testing.T) {
	path := filepath.Join(t.TempDir(), "household.db")
	database, err := db.New(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url) VALUES ('old', 'Old album', 'https://immich.example')`); err != nil {
		t.Fatal(err)
	}

	// A database from before the report tables existed.
	if _, err := database.Exec(`DROP INDEX IF EXISTS idx_immich_photo_reports_pending;
		DROP TABLE immich_photo_reports;
		DROP TABLE immich_photo_exclusions`); err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	for _, table := range []string{"immich_photo_reports", "immich_photo_exclusions"} {
		var count int
		if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&count); err != nil || count != 1 {
			t.Fatalf("table %s missing after Migrate (count %d): %v", table, count, err)
		}
	}

	var name string
	if err := database.QueryRow(`SELECT name FROM immich_sources WHERE id = 'old'`).Scan(&name); err != nil || name != "Old album" {
		t.Fatalf("existing sources were lost: %q %v", name, err)
	}

	// One pending report per source and photo.
	_, err = database.Exec(`INSERT INTO immich_photo_reports (id, source_id, asset_id) VALUES ('a', 'old', 'p1'), ('b', 'old', 'p1')`)
	if err == nil {
		t.Fatal("two pending reports were allowed for one photo")
	}
}