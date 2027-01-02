package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHiddenPlaylists(t *testing.T) {
	_, handler := setupMusicAPI(t)
	get := func(session, query string) musicLibraryResponse {
		t.Helper()
		rec := musicGet(t, handler, session, "/api/music/library?section="+query)
		if rec.Code != http.StatusOK {
			t.Fatalf("%s: %d %s", query, rec.Code, rec.Body)
		}
		var data musicLibraryResponse
		musicDecode(t, rec, &data)
		return data
	}
	put := func(session, server string, hidden bool, id string) int {
		t.Helper()
		req := httptest.NewRequest(http.MethodPut, "/api/music/playlists/"+id, strings.NewReader(fmt.Sprintf(`{"serverId":%q,"hidden":%t}`, server, hidden)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Origin", musicAppOrigin)
		req.Header.Set("X-Test-Session", session)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	const manage = "playlists&managePlaylists=true"
	before := get("parent", manage)
	var id, uri string
	for _, item := range before.Playlists {
		if id = playlistID(item.URI); id != "" {
			uri = item.URI
			break
		}
	}
	if id == "" {
		t.Fatalf("no library playlist to hide: %+v", before.Playlists)
	}
	if rec := musicGet(t, handler, "kid", "/api/music/library?section="+manage); rec.Code != http.StatusForbidden {
		t.Fatalf("a kid may choose playlists: %d", rec.Code)
	}
	if code := put("kid", before.AlbumServerID, true, id); code != http.StatusForbidden {
		t.Fatalf("a kid hid a playlist: %d", code)
	}
	if code := put("parent", "another", true, id); code != http.StatusConflict {
		t.Fatalf("another server: %d", code)
	}
	if code := put("parent", before.AlbumServerID, true, id); code != http.StatusOK {
		t.Fatalf("hide: %d", code)
	}
	has := func(items []musicLibraryItem) bool {
		for _, item := range items {
			if item.URI == uri {
				return true
			}
		}
		return false
	}
	seen := get("kid", "playlists")
	if has(seen.Playlists) || len(seen.Playlists) != len(before.Playlists)-1 || seen.Totals.Playlists == nil || *seen.Totals.Playlists != len(seen.Playlists) {
		t.Fatalf("hidden playlist is still listed: %+v", seen)
	}
	if first := get("kid", "playlists&limit=1"); len(first.Playlists) != 1 || first.Playlists[0].URI != seen.Playlists[0].URI {
		t.Fatalf("first page: %+v", first.Playlists)
	}
	if has(get("kid", "favorites").Playlists) {
		t.Fatal("hidden playlist is still in Favorites")
	}
	marked := false
	for _, item := range get("parent", manage).Playlists {
		marked = marked || item.URI == uri && item.Hidden
	}
	if !marked {
		t.Fatal("the hidden playlist is not marked")
	}
	if put("parent", before.AlbumServerID, false, id); !has(get("kid", "playlists").Playlists) {
		t.Fatal("the playlist did not come back")
	}
}
