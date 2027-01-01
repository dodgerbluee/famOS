package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/service"
)

func TestMusicAlbumOverrides(t *testing.T) {
	fixture := newMusicAssistantFixture(t)
	svc := service.NewMusicService(musicTestDB(t))
	musicSeedServer(t, svc, musicFamilyID, fixture.server.URL)
	handler := musicTestRouter(t, svc, musicTestConfig())
	const manage = "/api/music/library?section=albums&manageAlbums=true"
	get := func(session, path string) musicLibraryResponse {
		t.Helper()
		rec := musicGet(t, handler, session, path)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, rec.Code, rec.Body.String())
		}
		var data musicLibraryResponse
		musicDecode(t, rec, &data)
		return data
	}
	serverID := get("parent", manage).AlbumServerID
	if serverID == "" {
		t.Fatal("missing album server ID")
	}
	putAlbum := func(id, session, origin string, data map[string]any, want int) {
		t.Helper()
		body, err := json.Marshal(data)
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPut, "/api/music/albums/"+id, bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", origin)
		req.Header.Set("X-Test-Session", session)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("PUT as %s: %d %s, want %d", session, rec.Code, rec.Body.String(), want)
		}
	}
	put := func(session, origin string, data map[string]any, want int) {
		t.Helper()
		putAlbum("1", session, origin, data, want)
	}
	for _, path := range []string{manage, manage + "&hiddenAlbums=true"} {
		if rec := musicGet(t, handler, "kid", path); rec.Code != http.StatusForbidden {
			t.Fatalf("management allowed for kid: %d", rec.Code)
		}
	}
	put("kid", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true}, http.StatusForbidden)
	put("parent", "https://other.example", map[string]any{"serverId": serverID, "hidden": true}, http.StatusForbidden)
	put("parent", musicAppOrigin, map[string]any{"serverId": "wrong", "hidden": true}, http.StatusConflict)
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true, "cover": "bm90IGEganBlZw=="}, http.StatusBadRequest)

	var cover bytes.Buffer
	if err := jpeg.Encode(&cover, image.NewRGBA(image.Rect(0, 0, 12, 12)), nil); err != nil {
		t.Fatal(err)
	}
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true}, http.StatusOK)
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "cover": base64.StdEncoding.EncodeToString(cover.Bytes())}, http.StatusOK)
	const browse = "/api/music/library?section=albums"
	listed := get("kid", browse+"&limit=2&offset=1")
	if len(listed.Albums) != 2 || listed.Albums[0].URI != "library://album/3" || listed.Totals.Albums == nil || *listed.Totals.Albums != 4 {
		t.Fatalf("album visibility must apply before paging: %+v", listed)
	}
	if got := get("parent", "/api/music/library?section=favorites"); len(got.Albums) != 0 || got.Albums == nil {
		t.Fatalf("hidden album in Favorites, or null albums: %+v", got.Albums)
	}
	hidden := get("parent", manage+"&hiddenAlbums=true").Albums
	if len(hidden) != 1 || !hidden[0].Hidden || !hidden[0].CustomCover || hidden[0].OriginalArtwork == "" {
		t.Fatalf("hidden management item lacks override metadata: %+v", hidden)
	}
	url := hidden[0].Artwork
	if rec := musicGet(t, handler, "kid", url); rec.Code != http.StatusNotFound {
		t.Fatalf("hidden cover access: %d", rec.Code)
	}
	if rec := musicGet(t, handler, "parent", url); rec.Code != http.StatusOK || rec.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("cover response: %d %v", rec.Code, rec.Header())
	}
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": false}, http.StatusOK)
	if got := get("kid", browse).Albums[0]; got.Hidden || got.Artwork != url {
		t.Fatalf("showing an album dropped its cover: %+v", got)
	}
	if rec := musicGet(t, handler, "kid", url); rec.Code != http.StatusOK {
		t.Fatalf("visible cover access: %d", rec.Code)
	}
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": false, "cover": ""}, http.StatusOK)
	if got := get("kid", browse).Albums[0]; got.CustomCover || got.Artwork != hidden[0].OriginalArtwork {
		t.Fatalf("original cover not restored: %+v", got)
	}
	if rec := musicGet(t, handler, "parent", url); rec.Code != http.StatusNotFound {
		t.Fatalf("removed cover still available: %d", rec.Code)
	}
	putAlbum("10001", "parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true}, http.StatusOK)
	fixture.reset()
	if far := get("parent", manage+"&hiddenAlbums=true&search=Far").Albums; len(far) != 1 || far[0].URI != "library://album/10001" {
		t.Fatalf("hidden album beyond browse window not found: %+v", far)
	}
	musicWantCommands(t, fixture, musicCall("music/albums/get", map[string]any{"item_id": "10001", "provider_instance_id_or_domain": "library", "allow_update_metadata": false}))
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true, "cover": base64.StdEncoding.EncodeToString(cover.Bytes())}, http.StatusOK)
	server, err := svc.ServerForFamily(musicFamilyID)
	if err != nil {
		t.Fatal(err)
	}
	replacement := newMusicAssistantFixture(t)
	if _, err := svc.UpdateServer(server.ID, musicFamilyID, "", replacement.server.URL, "another-token", false, false); err != nil {
		t.Fatal(err)
	}
	put("parent", musicAppOrigin, map[string]any{"serverId": serverID, "hidden": true}, http.StatusConflict)
	fresh := get("parent", manage)
	if fresh.AlbumServerID == serverID || len(fresh.Albums) == 0 || fresh.Albums[0].Hidden || fresh.Albums[0].CustomCover {
		t.Fatalf("new library inherited overrides: %+v", fresh)
	}
}

func TestMusicAlbumShuffleKeepsPagesStableAndReusesSourceBatch(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	get := func(seed, paging string) []musicLibraryItem {
		t.Helper()
		rec := musicGet(t, handler, "parent", "/api/music/library?section=albums&sort=random&shuffleSeed="+seed+paging)
		if rec.Code != http.StatusOK {
			t.Fatalf("shuffle: %d %s", rec.Code, rec.Body.String())
		}
		var response musicLibraryResponse
		musicDecode(t, rec, &response)
		return response.Albums
	}
	all := get("seed-a", "")
	first, second := get("seed-a", "&limit=2"), get("seed-a", "&limit=2&offset=2")
	if len(all) != 5 || len(first) != 2 || len(second) != 2 {
		t.Fatalf("unexpected shuffle pages: %v %v %v", all, first, second)
	}
	for i, item := range append(first, second...) {
		if item.URI != all[i].URI {
			t.Fatalf("page turn changed shuffle order at %d", i)
		}
	}
	other := get("seed-b", "")
	changed := false
	for i, item := range other {
		changed = changed || item.URI != all[i].URI
	}
	if len(other) != len(all) || !changed {
		t.Fatal("new shuffle did not change ordering")
	}
	musicWantCommands(t, fixture, musicCall("music/albums/library_items", map[string]any{
		"search": "", "limit": float64(musicMaxLimit), "offset": float64(0), "order_by": "sort_name",
	}))
}
