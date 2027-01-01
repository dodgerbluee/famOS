package api

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/gorilla/websocket"
)

// albumDelete is one recorded DELETE of album assets.
type albumDelete struct {
	Path string
	Key  string
	IDs  []string
}

// immichStub is an httptest Immich server for the report tests: a two-photo
// album, one of them a Live Photo, that answers album removals and fails the
// test on any request that is not the album fetch, an album removal, or a read
// of a photo or clip. A write to Immich other than POST /api/search/metadata
// and DELETE /api/albums/{album}/assets therefore cannot slip through.
type immichStub struct {
	*httptest.Server

	mu      sync.Mutex
	deletes []albumDelete

	// deleteStatus, when not 0, answers the album removal with this status
	// instead of a successful list.
	deleteStatus int
	// respondToAlbumDelete, when set, answers the album removal itself.
	respondToAlbumDelete func(w http.ResponseWriter, ids []string)
}

func immichFixture(t *testing.T) *immichStub {
	t.Helper()
	stub := &immichStub{}
	stub.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stub.mu.Lock()
		deleteStatus := stub.deleteStatus
		respond := stub.respondToAlbumDelete
		stub.mu.Unlock()

		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/api/search/metadata":
			io.WriteString(w, `{"assets":{"items":[`+
				`{"id":"photo-1","fileCreatedAt":"2024-05-01T10:00:00Z"},`+
				`{"id":"photo-2","fileCreatedAt":"2024-06-02T08:30:00Z","livePhotoVideoId":"clip-2"}]}}`)
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/api/albums/") && strings.HasSuffix(r.URL.Path, "/assets"):
			var body struct {
				IDs []string `json:"ids"`
			}
			json.NewDecoder(r.Body).Decode(&body)
			stub.mu.Lock()
			stub.deletes = append(stub.deletes, albumDelete{Path: r.URL.Path, Key: r.Header.Get("x-api-key"), IDs: body.IDs})
			stub.mu.Unlock()
			switch {
			case deleteStatus != 0:
				w.WriteHeader(deleteStatus)
			case respond != nil:
				respond(w, body.IDs)
			default:
				entries := make([]string, 0, len(body.IDs))
				for _, id := range body.IDs {
					entries = append(entries, `{"id":"`+id+`","success":true}`)
				}
				io.WriteString(w, "["+strings.Join(entries, ",")+"]")
			}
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
	return stub
}

func (s *immichStub) recordedDeletes() []albumDelete {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]albumDelete(nil), s.deletes...)
}

func (s *immichStub) setDeleteStatus(status int) {
	s.mu.Lock()
	s.deleteStatus = status
	s.mu.Unlock()
}

type photoReportBody struct {
	ID             string   `json:"id"`
	AssetID        string   `json:"assetId"`
	SourceName     string   `json:"sourceName"`
	PhotoCreatedAt string   `json:"photoCreatedAt"`
	Status         string   `json:"status"`
	AlbumNames     []string `json:"albumNames"`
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
			`{"assetId":"`+assetID+`","sourceId":"album"}`)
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
	for _, report := range reports {
		if len(report.AlbumNames) != 1 || report.AlbumNames[0] != "Family album" {
			t.Fatalf("report does not name the album that holds the photo: %+v", report)
		}
	}

	// Ignore keeps the photo in the album, sends nothing to Immich, and lets
	// it be reported again later.
	expect(t, call("mom", "POST", "/api/immich/reports/"+first.ID+"/ignore", ""), http.StatusOK, "ignore")
	if deletes := upstream.recordedDeletes(); len(deletes) != 0 {
		t.Fatalf("ignore wrote to Immich: %+v", deletes)
	}
	album := call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album after ignore")
	if !strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("ignore hid the photo from the album: %s", album.Body)
	}
	expect(t, report("sam", "photo-1"), http.StatusCreated, "report an ignored photo again")

	// The Live Photo of the photo to be removed works before it is removed.
	motion := call("mom", "GET", "/api/immich/assets/photo-2/motion?source=album", "")
	expect(t, motion, http.StatusOK, "live photo before removal")

	// Remove takes the photo out of the Immich album with the source's own
	// URL, album and key, and drops it from the cached album so its photo and
	// motion proxies return 404. Other photos stay.
	expect(t, call("mom", "POST", "/api/immich/reports/"+secondBody.ID+"/remove", ""), http.StatusOK, "remove")
	deletes := upstream.recordedDeletes()
	if len(deletes) != 1 {
		t.Fatalf("expected exactly one album removal, got %+v", deletes)
	}
	if deletes[0].Path != "/api/albums/album-1/assets" ||
		len(deletes[0].IDs) != 1 || deletes[0].IDs[0] != "photo-2" ||
		deletes[0].Key != "album-key" {
		t.Fatalf("album removal asked for the wrong album, photo or key: %+v", deletes[0])
	}
	album = call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album after remove")
	if strings.Contains(album.Body.String(), `"id":"photo-2"`) {
		t.Fatalf("remove did not take the photo out of the cached album: %s", album.Body)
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

	// Deleting the source also deletes its reports.
	expect(t, call("mom", "DELETE", "/api/immich/sources/album", ""), http.StatusOK, "delete source")
	var rows int
	if err := database.QueryRow(`SELECT COUNT(*) FROM immich_photo_reports`).Scan(&rows); err != nil {
		t.Fatal(err)
	}
	if rows != 0 {
		t.Fatalf("%d reports survived the source deletion", rows)
	}
}

func TestImmichRemoveTakesPhotoFromEveryAlbum(t *testing.T) {
	upstream := immichFixture(t)
	defer upstream.Close()

	database, call := household(t)
	// Two albums on the same Immich server, each showing the photo.
	for _, src := range []struct{ id, name, album, key string }{
		{"album-a", "Family album", "album-1", "key-a"},
		{"album-b", "Living room", "album-2", "key-b"},
	} {
		if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
			VALUES (?, ?, ?, ?, ?, 1)`, src.id, src.name, upstream.URL, src.key, src.album); err != nil {
			t.Fatal(err)
		}
	}

	// The photo is reported from each album.
	first := call("wall", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album-a"}`)
	expect(t, first, http.StatusCreated, "report from the first album")
	var a photoReportBody
	json.Unmarshal(first.Body.Bytes(), &a)
	b := call("sam", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album-b"}`)
	expect(t, b, http.StatusCreated, "report from the second album")
	var bb photoReportBody
	json.Unmarshal(b.Body.Bytes(), &bb)

	// Each report names both albums that currently hold the photo.
	listed := call("mom", "GET", "/api/immich/reports", "")
	expect(t, listed, http.StatusOK, "list")
	var reports []photoReportBody
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 2 {
		t.Fatalf("expected two pending reports, got %+v", reports)
	}
	for _, report := range reports {
		names := strings.Join(report.AlbumNames, ",")
		if names != "Family album,Living room" && names != "Living room,Family album" {
			t.Fatalf("report does not name both albums: %+v", report)
		}
	}

	// Removing one report takes the photo out of both albums, once each.
	expect(t, call("mom", "POST", "/api/immich/reports/"+a.ID+"/remove", ""), http.StatusOK, "remove")
	deletes := upstream.recordedDeletes()
	if len(deletes) != 2 {
		t.Fatalf("expected two album removals, got %+v", deletes)
	}
	byPath := map[string]albumDelete{}
	for _, d := range deletes {
		byPath[d.Path] = d
	}
	if d, ok := byPath["/api/albums/album-1/assets"]; !ok ||
		len(d.IDs) != 1 || d.IDs[0] != "photo-1" || d.Key != "key-a" {
		t.Fatalf("first album removal is wrong: %+v", deletes)
	}
	if d, ok := byPath["/api/albums/album-2/assets"]; !ok ||
		len(d.IDs) != 1 || d.IDs[0] != "photo-1" || d.Key != "key-b" {
		t.Fatalf("second album removal is wrong: %+v", deletes)
	}

	// Both reports are resolved and the photo is gone from the album.
	listed = call("mom", "GET", "/api/immich/reports", "")
	reports = nil
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 0 {
		t.Fatalf("reports still pending: %+v", reports)
	}
	album := call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album after remove")
	if strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("photo is still in the album: %s", album.Body)
	}
	expect(t, call("mom", "GET", "/api/immich/assets/photo-1?source=album-a", ""), http.StatusNotFound, "proxy after remove")
}

func TestImmichRemoveCallsEachAlbumOnce(t *testing.T) {
	upstream := immichFixture(t)
	defer upstream.Close()

	database, call := household(t)
	// Two sources share one Immich URL and album; one call covers both.
	for _, src := range []struct{ id, name, key string }{
		{"album-a", "Family album", "key-a"},
		{"album-b", "Twin album", "key-b"},
	} {
		if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
			VALUES (?, ?, ?, ?, 'album-1', 1)`, src.id, src.name, upstream.URL, src.key); err != nil {
			t.Fatal(err)
		}
	}

	created := call("wall", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album-a"}`)
	expect(t, created, http.StatusCreated, "report")
	var report photoReportBody
	json.Unmarshal(created.Body.Bytes(), &report)
	twin := call("sam", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album-b"}`)
	expect(t, twin, http.StatusCreated, "second report")

	expect(t, call("mom", "POST", "/api/immich/reports/"+report.ID+"/remove", ""), http.StatusOK, "remove")
	deletes := upstream.recordedDeletes()
	if len(deletes) != 1 {
		t.Fatalf("expected exactly one album removal, got %+v", deletes)
	}
	if deletes[0].Path != "/api/albums/album-1/assets" ||
		len(deletes[0].IDs) != 1 || deletes[0].IDs[0] != "photo-1" {
		t.Fatalf("album removal is wrong: %+v", deletes[0])
	}
	if deletes[0].Key != "key-a" && deletes[0].Key != "key-b" {
		t.Fatalf("album removal used an unknown key: %+v", deletes[0])
	}

	listed := call("mom", "GET", "/api/immich/reports", "")
	reports := []photoReportBody{}
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 0 {
		t.Fatalf("reports still pending: %+v", reports)
	}
}

func TestImmichRemoveNotFoundCountsAsSuccess(t *testing.T) {
	upstream := immichFixture(t)
	defer upstream.Close()
	upstream.mu.Lock()
	upstream.respondToAlbumDelete = func(w http.ResponseWriter, ids []string) {
		entries := make([]string, 0, len(ids))
		for _, id := range ids {
			entries = append(entries, `{"id":"`+id+`","success":false,"error":"not_found"}`)
		}
		io.WriteString(w, "["+strings.Join(entries, ",")+"]")
	}
	upstream.mu.Unlock()

	database, call := household(t)
	if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
		VALUES ('album', 'Family album', ?, 'album-key', 'album-1', 1)`, upstream.URL); err != nil {
		t.Fatal(err)
	}
	created := call("wall", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album"}`)
	expect(t, created, http.StatusCreated, "report")
	var report photoReportBody
	json.Unmarshal(created.Body.Bytes(), &report)

	// Immich says the photo is already out of the album: that is success.
	expect(t, call("mom", "POST", "/api/immich/reports/"+report.ID+"/remove", ""), http.StatusOK, "remove")
	listed := call("mom", "GET", "/api/immich/reports", "")
	reports := []photoReportBody{}
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 0 {
		t.Fatalf("report still pending after not_found: %+v", reports)
	}
	album := call("mom", "GET", "/api/immich/album", "")
	if strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("photo is still in the album: %s", album.Body)
	}
}

func TestImmichRemoveAlbumFailures(t *testing.T) {
	cases := []struct {
		name    string
		prepare func(stub *immichStub)
		want    string
	}{
		{"invalid key", func(s *immichStub) { s.setDeleteStatus(401) }, "not valid"},
		{"missing permission", func(s *immichStub) { s.setDeleteStatus(403) }, "albumAsset.delete"},
		{"album not editable", func(s *immichStub) { s.setDeleteStatus(400) }, "cannot edit"},
		{"no_permission entry", func(s *immichStub) {
			s.mu.Lock()
			s.respondToAlbumDelete = func(w http.ResponseWriter, ids []string) {
				entries := make([]string, 0, len(ids))
				for _, id := range ids {
					entries = append(entries, `{"id":"`+id+`","success":false,"error":"no_permission"}`)
				}
				io.WriteString(w, "["+strings.Join(entries, ",")+"]")
			}
			s.mu.Unlock()
		}, "albumAsset.delete"},
		{"unreadable answer", func(s *immichStub) {
			s.mu.Lock()
			s.respondToAlbumDelete = func(w http.ResponseWriter, ids []string) {
				io.WriteString(w, "this is not an answer Immich sends")
			}
			s.mu.Unlock()
		}, "could not remove"},
		{"missing entry", func(s *immichStub) {
			s.mu.Lock()
			s.respondToAlbumDelete = func(w http.ResponseWriter, ids []string) {
				io.WriteString(w, `[]`)
			}
			s.mu.Unlock()
		}, "could not remove"},
		{"unreachable server", nil, "Could not reach"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			stub := immichFixture(t)
			if tc.prepare != nil {
				tc.prepare(stub)
			}
			serverURL := stub.URL
			if tc.name == "unreachable server" {
				stub.Close()
			} else {
				defer stub.Close()
			}

			database, call := household(t)
			if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
				VALUES ('album', 'Family album', ?, 'album-key', 'album-1', 1)`, serverURL); err != nil {
				t.Fatal(err)
			}

			// With the server unreachable the photo cannot be reported through
			// the album, so the report goes straight to the database.
			var reportID string
			if tc.name == "unreachable server" {
				reportID = "rep-1"
				if _, err := database.Exec(`INSERT INTO immich_photo_reports (id, source_id, asset_id, source_name, photo_created_at)
					VALUES ('rep-1', 'album', 'photo-1', 'Family album', '2024-05-01T10:00:00Z')`); err != nil {
					t.Fatal(err)
				}
			} else {
				created := call("wall", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album"}`)
				expect(t, created, http.StatusCreated, "report")
				var report photoReportBody
				json.Unmarshal(created.Body.Bytes(), &report)
				reportID = report.ID
			}

			removed := call("mom", "POST", "/api/immich/reports/"+reportID+"/remove", "")
			expect(t, removed, http.StatusBadGateway, tc.name+" removal")
			message := removed.Body.String()
			if !strings.Contains(message, tc.want) {
				t.Errorf("message %q does not say %q", message, tc.want)
			}
			if !strings.Contains(message, "Family album") {
				t.Errorf("message %q does not name the album: %q", message, message)
			}
			if strings.Contains(message, "album-key") {
				t.Errorf("message %q exposes the API key", message)
			}

			// The report stays pending, and the photo stays in the album.
			listed := call("mom", "GET", "/api/immich/reports", "")
			expect(t, listed, http.StatusOK, "list")
			reports := []photoReportBody{}
			json.Unmarshal(listed.Body.Bytes(), &reports)
			if len(reports) != 1 || reports[0].ID != reportID {
				t.Fatalf("report did not stay pending: %+v", reports)
			}
			if tc.name != "unreachable server" {
				album := call("mom", "GET", "/api/immich/album", "")
				expect(t, album, http.StatusOK, "album")
				if !strings.Contains(album.Body.String(), `"id":"photo-1"`) {
					t.Fatalf("the photo left the album although the removal failed: %s", album.Body)
				}
			}
		})
	}
}

func TestImmichRemovePartialFailureCanBeRetried(t *testing.T) {
	failing := immichFixture(t)
	failing.setDeleteStatus(500)
	defer failing.Close()

	good := immichFixture(t)
	defer good.Close()

	database, call := household(t)
	if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
		VALUES ('album-a', 'Family album', ?, 'key-a', 'album-1', 1)`, good.URL); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
		VALUES ('album-b', 'Living room', ?, 'key-b', 'album-2', 1)`, failing.URL); err != nil {
		t.Fatal(err)
	}

	created := call("wall", "POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album-a"}`)
	expect(t, created, http.StatusCreated, "report")
	var report photoReportBody
	json.Unmarshal(created.Body.Bytes(), &report)

	// One album fails: the report stays pending and the answer is 502.
	expect(t, call("mom", "POST", "/api/immich/reports/"+report.ID+"/remove", ""), http.StatusBadGateway, "remove with one album failing")
	listed := call("mom", "GET", "/api/immich/reports", "")
	reports := []photoReportBody{}
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 1 {
		t.Fatalf("report did not stay pending: %+v", reports)
	}

	// The album works now, and the second try succeeds for both albums.
	failing.setDeleteStatus(0)
	expect(t, call("mom", "POST", "/api/immich/reports/"+report.ID+"/remove", ""), http.StatusOK, "retry")

	listed = call("mom", "GET", "/api/immich/reports", "")
	reports = nil
	json.Unmarshal(listed.Body.Bytes(), &reports)
	if len(reports) != 0 {
		t.Fatalf("report still pending after the retry: %+v", reports)
	}
	album := call("mom", "GET", "/api/immich/album", "")
	expect(t, album, http.StatusOK, "album")
	if strings.Contains(album.Body.String(), `"id":"photo-1"`) {
		t.Fatalf("photo is still in the album: %s", album.Body)
	}
}

func TestImmichRemoveBroadcastsAlbumUpdated(t *testing.T) {
	upstream := immichFixture(t)
	defer upstream.Close()

	router, database, _ := buildTestRouterWithHub(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam');
		INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled)
		VALUES ('album', 'Family album', ?, 'album-key', 'album-1', 1)`, upstream.URL); err != nil {
		t.Fatal(err)
	}
	token, err := auth.CreateSession(database, "test-secret", "mom", "user")
	if err != nil {
		t.Fatal(err)
	}

	server := httptest.NewServer(router)
	defer server.Close()
	call := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: "session", Value: token})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}

	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws",
		http.Header{"Cookie": {"session=" + token}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(10 * time.Second))

	created := call("POST", "/api/immich/reports", `{"assetId":"photo-1","sourceId":"album"}`)
	expect(t, created, http.StatusCreated, "report")
	var report photoReportBody
	json.Unmarshal(created.Body.Bytes(), &report)

	expect(t, call("POST", "/api/immich/reports/"+report.ID+"/remove", ""), http.StatusOK, "remove")
	for {
		_, message, err := conn.ReadMessage()
		if err != nil {
			t.Fatalf("screensaver socket did not receive the album update: %v", err)
		}
		if bytes.Contains(message, []byte("immich_album_updated")) {
			return
		}
	}
}

func TestImmichConnectionTestNotesRemovalPermission(t *testing.T) {
	cases := []struct {
		name      string
		keyStatus int
		keyBody   string
		warns     bool
	}{
		{"without the permission", 200, `{"permissions":["album.read","asset.download"]}`, true},
		{"with the permission", 200, `{"permissions":["album.read","albumAsset.delete"]}`, false},
		{"with all permissions", 200, `{"permissions":["all"]}`, false},
		{"with an empty list", 200, `{"permissions":[]}`, true},
		{"without a permissions list", 200, `{"name":"family-key"}`, false},
		{"failed check", 500, `{"error":"boom"}`, false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/albums/album-1":
					io.WriteString(w, `{"albumName":"Family album","assetCount":2}`)
				case "/api/api-keys/me":
					w.WriteHeader(tc.keyStatus)
					io.WriteString(w, tc.keyBody)
				default:
					t.Errorf("unexpected Immich request %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer upstream.Close()

			database, err := db.New(":memory:")
			if err != nil {
				t.Fatal(err)
			}
			defer database.Close()
			if err := database.Migrate(); err != nil {
				t.Fatal(err)
			}

			result := service.NewImmichService(database).TestConfig(context.Background(), upstream.URL, "album-key", "album-1")
			if !result.OK {
				t.Fatalf("connection test failed: %+v", result)
			}
			if !strings.Contains(result.Message, "Family album") {
				t.Fatalf("connection test lost the album message: %q", result.Message)
			}
			warned := strings.Contains(result.Message, "cannot remove photos from the album")
			if warned != tc.warns {
				t.Fatalf("message warning %v, want %v: %q", warned, tc.warns, result.Message)
			}
		})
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
		DROP TABLE IF EXISTS immich_photo_exclusions`); err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	for _, table := range []string{"immich_photo_reports", "immich_photo_exclusions"} {
		var count int
		if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&count); err != nil {
			t.Fatal(err)
		}
		want := 1
		if table == "immich_photo_exclusions" {
			// Removals go through Immich now; the local hidden list is gone.
			want = 0
		}
		if count != want {
			t.Fatalf("table %s: got %d, want %d", table, count, want)
		}
	}
	var indexes int
	if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = 'idx_immich_photo_reports_pending'`).Scan(&indexes); err != nil || indexes != 1 {
		t.Fatalf("pending-report index missing after Migrate: %v", err)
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

func TestImmichExclusionsMigrationReopensHiddenReports(t *testing.T) {
	path := filepath.Join(t.TempDir(), "household.db")
	database, err := db.New(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	// Put the database back to the shape before removals went through Immich:
	// a local hidden-photo list, and reports resolved against it.
	if _, err := database.Exec(`
		CREATE TABLE immich_photo_exclusions (
			source_id TEXT NOT NULL REFERENCES immich_sources(id) ON DELETE CASCADE,
			asset_id TEXT NOT NULL,
			created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (source_id, asset_id)
		);
		INSERT INTO immich_sources (id, name, url) VALUES
			('src-1', 'Family album', 'https://immich.example'),
			('src-2', 'Living room', 'https://other.example');
		INSERT INTO immich_photo_reports (id, source_id, asset_id, status, resolved_at) VALUES
			('old-1', 'src-1', 'photo-1', 'removed', '2024-01-01 00:00:00'),
			('old-2', 'src-1', 'photo-1', 'removed', '2024-02-01 00:00:00'),
			('kept', 'src-2', 'photo-2', 'removed', '2024-01-01 00:00:00'),
			('pend', 'src-2', 'photo-2', 'pending', NULL);
		INSERT INTO immich_photo_exclusions (source_id, asset_id) VALUES
			('src-1', 'photo-1'), ('src-2', 'photo-2'), ('src-1', 'photo-9');`); err != nil {
		t.Fatal(err)
	}

	// Roll the version back so the new migration runs again.
	if _, err := database.Exec(`PRAGMA user_version = 7`); err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	var tables int
	if err := database.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'immich_photo_exclusions'`).Scan(&tables); err != nil {
		t.Fatal(err)
	}
	if tables != 0 {
		t.Fatal("immich_photo_exclusions still exists")
	}

	rows, err := database.Query(`SELECT id, status, COALESCE(resolved_at, '') FROM immich_photo_reports`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	statuses := map[string][2]string{}
	for rows.Next() {
		var id, status, resolved string
		if err := rows.Scan(&id, &status, &resolved); err != nil {
			t.Fatal(err)
		}
		statuses[id] = [2]string{status, resolved}
	}
	// The newest hidden report per photo reopens so it can be removed properly;
	// a pair that already has a pending report keeps it.
	want := map[string][2]string{
		"old-1": {"removed", "2024-01-01 00:00:00"}, // not the newest of its pair
		"old-2": {"pending", ""},                    // reopened, no resolved date
		"kept":  {"removed", "2024-01-01 00:00:00"}, // its pair already has a pending report
		"pend":  {"pending", ""},
	}
	if len(statuses) != len(want) {
		t.Fatalf("reports changed unexpectedly: %+v", statuses)
	}
	for id, expected := range want {
		if statuses[id] != expected {
			t.Errorf("report %s: got %v, want %v", id, statuses[id], expected)
		}
	}

	var sources int
	if err := database.QueryRow(`SELECT COUNT(*) FROM immich_sources`).Scan(&sources); err != nil || sources != 2 {
		t.Fatalf("immich sources were lost: %d %v", sources, err)
	}

	// A new database without the table migrates without trouble.
	fresh, err := db.New(filepath.Join(t.TempDir(), "fresh.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { fresh.Close() })
	if err := fresh.Migrate(); err != nil {
		t.Fatal(err)
	}
	var freshTables int
	if err := fresh.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'immich_photo_exclusions'`).Scan(&freshTables); err != nil {
		t.Fatal(err)
	}
	if freshTables != 0 {
		t.Fatal("a new database has the old hidden-photo list")
	}
}
