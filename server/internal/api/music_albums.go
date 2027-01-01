package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"image/jpeg"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"golang.org/x/sync/errgroup"
)

const musicCoverMaxBytes = 2 << 20
const musicCoverMaxDimension = 2048

type albumBatchKey struct {
	library, search, sort string
	credential            [32]byte
	favorites             bool
	offset, limit         int
}

type albumBatchEntry struct {
	items []musicLibraryItem
	count int
	at    time.Time
}

type albumBatchCache struct {
	mu      sync.Mutex
	entries map[albumBatchKey]albumBatchEntry
}

// Cache undecorated batches only: each page still applies current overrides.
// The bounded cache lets a page turn (or a new shuffle) reuse previous reads.
func (h *MusicHandler) cachedAlbumBatch(ctx context.Context, session *musicSession, q musicListQuery) ([]musicLibraryItem, int, error) {
	key := albumBatchKey{session.server.LibraryID(), q.search, q.sort, sha256.Sum256([]byte(session.server.Token)), q.favorites, q.offset, q.limit}
	c := &h.albumCache
	c.mu.Lock()
	entry, ok := c.entries[key]
	c.mu.Unlock()
	if ok && time.Since(entry.at) < time.Minute {
		return entry.items, entry.count, nil
	}
	items, count, err := h.libraryBatch(ctx, session, "music/albums/library_items", q)
	if err != nil {
		return nil, 0, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = make(map[albumBatchKey]albumBatchEntry)
	}
	if len(c.entries) >= 128 {
		oldest, at := key, time.Now()
		for k, e := range c.entries {
			if e.at.Before(at) {
				oldest, at = k, e.at
			}
		}
		delete(c.entries, oldest)
	}
	c.entries[key] = albumBatchEntry{items, count, time.Now()}
	return items, count, nil
}

func (h *MusicHandler) hiddenAlbumPage(ctx context.Context, session *musicSession, q musicListQuery, ids []string, decorate func(musicLibraryItem) (musicLibraryItem, bool)) ([]musicLibraryItem, *int, error) {
	items := make([]musicLibraryItem, len(ids))
	group, gctx := errgroup.WithContext(ctx)
	group.SetLimit(6)
	for i, id := range ids {
		group.Go(func() error {
			if gctx.Err() != nil {
				return gctx.Err()
			}
			var album maLibraryItem
			err := session.client.Call(gctx, "music/albums/get", map[string]any{
				"item_id": id, "provider_instance_id_or_domain": "library", "allow_update_metadata": false,
			}, &album)
			var upstream *service.MusicAssistantHTTPError
			// MA 2.10.16 maps deleted items to a generic HTTP 500. Keep the
			// entry editable, so one stale ID can't block every other album.
			if errors.As(err, &upstream) && (upstream.Status == http.StatusInternalServerError || upstream.Status == http.StatusNotFound) {
				items[i], _ = decorate(musicLibraryItem{URI: "library://album/" + id, Name: "Unavailable album (" + id + ")"})
				return nil
			}
			if err != nil {
				return err
			}
			if item, ok := session.mapLibraryItem(album, strings.TrimSpace(album.URI)); ok && albumID(item.URI) == id {
				items[i], _ = decorate(item)
			}
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		return nil, nil, err
	}
	matches := make([]musicLibraryItem, 0, len(items))
	term := strings.ToLower(q.search)
	for _, item := range items {
		if item.URI != "" && (!q.favorites || item.Favorite) &&
			strings.Contains(strings.ToLower(item.Name+" "+strings.Join(item.Artists, " ")), term) {
			matches = append(matches, item)
		}
	}
	sort.Slice(matches, func(i, j int) bool {
		a, b := strings.ToLower(matches[i].Name), strings.ToLower(matches[j].Name)
		if a == b {
			return matches[i].URI < matches[j].URI
		}
		return a < b
	})
	total := len(matches)
	return matches[min(q.offset, total):min(q.offset+q.limit, total)], &total, nil
}

func albumID(uri string) string {
	id, ok := strings.CutPrefix(uri, "library://album/")
	if !ok || !musicLibraryID.MatchString(id) {
		return ""
	}
	return id
}

func (h *MusicHandler) albumListing(ctx context.Context, session *musicSession, query musicListQuery) ([]musicLibraryItem, *int, bool, error) {
	overrides, err := h.svc.AlbumOverrides(ctx, session.server)
	if err != nil {
		return nil, nil, false, err
	}
	hiddenIDs := make([]string, 0)
	for id, override := range overrides {
		if override.Hidden {
			hiddenIDs = append(hiddenIDs, id)
		}
	}
	shuffle := query.sort == "random" && (query.shuffleSeed != "" || (len(hiddenIDs) > 0 && !query.manageAlbums))
	filter := (len(hiddenIDs) > 0 && !query.manageAlbums) || shuffle
	decorate := func(item musicLibraryItem) (musicLibraryItem, bool) {
		id := albumID(item.URI)
		override := overrides[id]
		if (override.Hidden && !query.manageAlbums) || (query.hiddenAlbums && !override.Hidden) {
			return item, false
		}
		item.Hidden = override.Hidden
		if override.CoverVersion != "" {
			item.CustomCover = true
			if query.manageAlbums {
				item.OriginalArtwork = item.Artwork
			}
			item.Artwork = "/api/music/album-cover/" + url.PathEscape(id) + "?v=" + override.CoverVersion
		}
		return item, true
	}
	if query.hiddenAlbums {
		items, total, err := h.hiddenAlbumPage(ctx, session, query, hiddenIDs, decorate)
		return items, total, false, err
	}
	const command = "music/albums/library_items"
	if !filter {
		var total *int
		group, gctx := errgroup.WithContext(ctx)
		var items []musicLibraryItem
		group.Go(func() error {
			var err error
			items, err = h.libraryItems(gctx, session, command, query)
			return err
		})
		if query.search == "" || query.section == "" {
			group.Go(func() error { total = h.libraryCount(gctx, session, "music/albums/count", query.favorites); return nil })
		}
		if err := group.Wait(); err != nil {
			return nil, nil, false, err
		}
		for i, item := range items {
			items[i], _ = decorate(item)
		}
		return items, total, false, nil
	}

	// Filter BEFORE applying the visible offset. MA cannot exclude arbitrary
	// album IDs, so scan batches only when there is something to hide. Stop at
	// the first extra visible item rather than counting the entire library for
	// every page. An exhausted scan gives an exact visible total.
	page := make([]musicLibraryItem, 0, query.limit)
	visible := 0
	batch := query
	batch.limit = musicMaxLimit
	if shuffle {
		batch.sort = "sort_name"
	}
	var shuffled []musicLibraryItem
	var total *int
	// Hidden rows don't consume the visible paging allowance. Keep an upper
	// bound for exceptionally large libraries and tell the client if reached.
	scanLimit := min(2*musicMaxOffset, musicMaxOffset+query.limit+len(hiddenIDs))
	for batch.offset = 0; batch.offset < scanLimit; batch.offset += batch.limit {
		items, scanned, err := h.cachedAlbumBatch(ctx, session, batch)
		if err != nil {
			return nil, nil, false, err
		}
		for _, item := range items {
			item, show := decorate(item)
			if !show {
				continue
			}
			if shuffle {
				shuffled = append(shuffled, item)
				continue
			}
			if visible >= query.offset && len(page) < query.limit {
				page = append(page, item)
			}
			visible++
		}
		if scanned < batch.limit {
			total = &visible
			break
		}
		if !shuffle && visible > query.offset+query.limit {
			return page, nil, false, nil
		}
	}
	if shuffle {
		// A stable shuffled order keeps pagination from repeating or skipping
		// albums when an upstream random sort is re-evaluated for each batch.
		sort.Slice(shuffled, func(i, j int) bool {
			a, b := sha256.Sum256([]byte(query.shuffleSeed+"\x00"+shuffled[i].URI)), sha256.Sum256([]byte(query.shuffleSeed+"\x00"+shuffled[j].URI))
			return bytes.Compare(a[:], b[:]) < 0
		})
		visible = len(shuffled)
		start := min(query.offset, visible)
		page = append(page, shuffled[start:min(start+query.limit, visible)]...)
	}
	return page, total, total == nil, nil
}

func (h *MusicHandler) PutAlbumOverride(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !musicLibraryID.MatchString(id) {
		writeError(w, http.StatusBadRequest, "invalid album")
		return
	}
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	var req struct {
		ServerID string  `json:"serverId"`
		Hidden   *bool   `json:"hidden"`
		Cover    *string `json:"cover"`
	}
	if !h.decodeMusicJSON(w, r, &req, int64(base64.StdEncoding.EncodedLen(musicCoverMaxBytes)+1024)) {
		return
	}
	if req.Hidden == nil && req.Cover == nil {
		writeError(w, http.StatusBadRequest, "send an album visibility or cover change")
		return
	}
	if req.ServerID != session.server.LibraryID() {
		writeError(w, http.StatusConflict, "music server changed; reload the album list")
		return
	}
	var cover []byte
	if req.Cover != nil {
		cover = []byte{}
		if *req.Cover != "" {
			data, err := base64.StdEncoding.DecodeString(*req.Cover)
			if err != nil || len(data) > musicCoverMaxBytes {
				writeError(w, http.StatusBadRequest, "cover must be a JPEG under 2 MB")
				return
			}
			config, err := jpeg.DecodeConfig(bytes.NewReader(data))
			if err != nil || config.Width > musicCoverMaxDimension || config.Height > musicCoverMaxDimension {
				writeError(w, http.StatusBadRequest, "cover must be a valid JPEG no larger than 2048 pixels per side")
				return
			}
			image, err := jpeg.Decode(bytes.NewReader(data))
			var clean bytes.Buffer
			if err != nil || jpeg.Encode(&clean, image, &jpeg.Options{Quality: 85}) != nil || clean.Len() > musicCoverMaxBytes {
				writeError(w, http.StatusBadRequest, "could not read this cover; try a smaller image")
				return
			}
			cover = clean.Bytes()
		}
	}
	if err := h.svc.SaveAlbumOverride(r.Context(), session.server, id, req.Hidden, cover); errors.Is(err, service.ErrMusicLibraryChanged) {
		writeError(w, http.StatusConflict, "music server changed; reload the album list")
		return
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save album changes")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *MusicHandler) GetAlbumCover(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	version := r.URL.Query().Get("v")
	if !musicLibraryID.MatchString(id) || len(version) != 32 {
		http.NotFound(w, r)
		return
	}
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	cover, err := h.svc.AlbumCover(r.Context(), session.server, id, version, auth.HasPermission(auth.UserFromContext(r.Context()), "settings.edit"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Write(cover)
}
