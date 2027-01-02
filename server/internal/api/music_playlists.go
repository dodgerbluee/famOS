package api

import (
	"context"
	"errors"
	"net/http"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"golang.org/x/sync/errgroup"
)

func playlistID(uri string) string {
	id, ok := strings.CutPrefix(uri, "library://playlist/")
	if !ok || !musicLibraryID.MatchString(id) {
		return ""
	}
	return id
}

// playlistListing leaves out the hidden playlists, or marks them for the
// person who chooses which to hide.
func (h *MusicHandler) playlistListing(ctx context.Context, session *musicSession, query musicListQuery) ([]musicLibraryItem, *int, error) {
	const command = "music/playlists/library_items"
	hidden, err := h.svc.HiddenPlaylists(ctx, session.server)
	if err != nil {
		return nil, nil, err
	}
	if len(hidden) == 0 || query.managePlaylists {
		var items []musicLibraryItem
		var total *int
		group, gctx := errgroup.WithContext(ctx)
		group.Go(func() error {
			var err error
			items, err = h.libraryItems(gctx, session, command, query)
			return err
		})
		// Scoped searches cannot use collection totals. Preserve the legacy
		// combined response for callers that don't specify a section.
		if query.search == "" || query.section == "" {
			group.Go(func() error {
				total = h.libraryCount(gctx, session, "music/playlists/count", query.favorites)
				return nil
			})
		}
		if err := group.Wait(); err != nil {
			return nil, nil, err
		}
		for i := range items {
			items[i].Hidden = hidden[playlistID(items[i].URI)]
		}
		return items, total, nil
	}

	// Music Assistant cannot leave some out, so read them all and then take the
	// page. A family has far fewer playlists than albums.
	visible := []musicLibraryItem{}
	batch := query
	batch.limit = musicMaxLimit
	for batch.offset = 0; batch.offset <= musicMaxOffset; batch.offset += batch.limit {
		items, scanned, err := h.libraryBatch(ctx, session, command, batch)
		if err != nil {
			return nil, nil, err
		}
		for _, item := range items {
			if !hidden[playlistID(item.URI)] {
				visible = append(visible, item)
			}
		}
		if scanned < batch.limit {
			break
		}
	}
	total := len(visible)
	return visible[min(query.offset, total):min(query.offset+query.limit, total)], &total, nil
}

// PutPlaylist hides a playlist from this family, or shows it again.
func (h *MusicHandler) PutPlaylist(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !musicLibraryID.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid playlist")
		return
	}
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	var req struct {
		ServerID string `json:"serverId"`
		Hidden   *bool  `json:"hidden"`
	}
	if !h.decodeMusicJSON(w, r, &req, 1024) {
		return
	}
	if req.Hidden == nil {
		writeError(w, http.StatusBadRequest, "say whether to hide the playlist")
		return
	}
	err := service.ErrMusicLibraryChanged
	if req.ServerID == session.server.LibraryID() {
		err = h.svc.HidePlaylist(r.Context(), session.server, id, *req.Hidden)
	}
	if errors.Is(err, service.ErrMusicLibraryChanged) {
		writeError(w, http.StatusConflict, "music server changed; reload the playlists")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save the playlist")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
