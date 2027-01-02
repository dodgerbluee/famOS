package api

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"golang.org/x/sync/errgroup"
)

// musicListQuery is the bounded library search a browser may ask for.
type musicListQuery struct {
	section         string
	search          string
	limit           int
	offset          int
	favorites       bool
	manageAlbums    bool
	hiddenAlbums    bool
	managePlaylists bool
	shuffleSeed     string
	// sort is the upstream order_by field, already resolved from the name the
	// browser sent, and empty when the browser expressed no preference.
	sort string
}

// GetLibrary returns one requested section or the speaker directory. Older
// clients that omit section receive all collections and speakers as before.
func (h *MusicHandler) GetLibrary(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	query, ok := h.libraryQuery(w, r)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	// The library is several independent upstream reads. Fanning them out keeps
	// one reload inside the two-second budget AC13 asks for even when Music
	// Assistant answers slowly; walked one by one, every round trip would add
	// itself to the wait before a screen can show anything.
	var (
		playlists       []musicLibraryItem
		albums          []musicLibraryItem
		artists         []musicLibraryItem
		players         []musicPlayerRef
		totals          musicLibraryTotals
		albumsTruncated bool
	)
	group, gctx := errgroup.WithContext(ctx)
	for _, collection := range []struct {
		name  string
		items *[]musicLibraryItem
		total **int
	}{
		{"playlists", &playlists, &totals.Playlists},
		{"albums", &albums, &totals.Albums},
		{"artists", &artists, &totals.Artists},
	} {
		*collection.items = []musicLibraryItem{}
		if query.section != "" && query.section != "favorites" && query.section != collection.name {
			continue
		}
		prefix := "music/" + collection.name
		if collection.name == "playlists" {
			group.Go(func() error {
				var err error
				playlists, totals.Playlists, err = h.playlistListing(gctx, session, query)
				return err
			})
			continue
		}
		if collection.name == "albums" {
			group.Go(func() error {
				var err error
				albums, totals.Albums, albumsTruncated, err = h.albumListing(gctx, session, query)
				return err
			})
			continue
		}
		group.Go(func() error {
			var err error
			*collection.items, err = h.libraryItems(gctx, session, prefix+"/library_items", query)
			return err
		})
		// Scoped searches cannot use collection totals. Preserve the legacy
		// combined response for callers that don't specify a section.
		if query.search == "" || query.section == "" {
			group.Go(func() error {
				*collection.total = h.libraryCount(gctx, session, prefix+"/count", query.favorites)
				return nil
			})
		}
	}
	players = []musicPlayerRef{}
	if query.section == "" || query.section == "players" {
		group.Go(func() error {
			players = h.availablePlayers(gctx, session)
			return nil
		})
	}
	if err := group.Wait(); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	response := musicLibraryResponse{
		Playlists:       playlists,
		Albums:          albums,
		Artists:         artists,
		Players:         players,
		Totals:          totals,
		AlbumsTruncated: albumsTruncated,
		AlbumServerID:   session.server.LibraryID(),
	}
	writeJSON(w, http.StatusOK, response)
}

// libraryQuery reads and bounds the paging and search parameters. An unset
// parameter keeps its default rather than being forwarded as an empty string.
func (h *MusicHandler) libraryQuery(w http.ResponseWriter, r *http.Request) (musicListQuery, bool) {
	query := musicListQuery{limit: musicDefaultLimit}
	values := r.URL.Query()

	query.search = strings.TrimSpace(values.Get("search"))
	if utf8.RuneCountInString(query.search) > musicMaxSearch {
		writeError(w, http.StatusBadRequest, musicBadSearch)
		return query, false
	}

	if raw := strings.TrimSpace(values.Get("limit")); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > musicMaxLimit {
			writeError(w, http.StatusBadRequest, musicBadLimit)
			return query, false
		}
		query.limit = limit
	}
	if raw := strings.TrimSpace(values.Get("offset")); raw != "" {
		offset, err := strconv.Atoi(raw)
		if err != nil || offset < 0 || offset > musicMaxOffset {
			writeError(w, http.StatusBadRequest, musicBadOffset)
			return query, false
		}
		query.offset = offset
	}
	if raw := strings.TrimSpace(values.Get("favorites")); raw != "" {
		favorites, err := strconv.ParseBool(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, musicBadFavorites)
			return query, false
		}
		query.favorites = favorites
	}
	query.section = values.Get("section")
	switch query.section {
	case "", "players", "playlists", "albums", "artists":
	case "favorites":
		query.favorites = true
	default:
		writeError(w, http.StatusBadRequest, "unknown music library section")
		return query, false
	}
	if values.Get("manageAlbums") == "true" {
		if query.section != "albums" || !auth.HasPermission(auth.UserFromContext(r.Context()), "settings.edit") {
			writeError(w, http.StatusForbidden, "album management is not available for this session")
			return query, false
		}
		query.manageAlbums = true
		query.hiddenAlbums = values.Get("hiddenAlbums") == "true"
	}
	if values.Get("managePlaylists") == "true" {
		if query.section != "playlists" || !auth.HasPermission(auth.UserFromContext(r.Context()), "settings.edit") {
			writeError(w, http.StatusForbidden, "choosing playlists is not available for this session")
			return query, false
		}
		query.managePlaylists = true
	}
	if raw := strings.ToLower(strings.TrimSpace(values.Get("sort"))); raw != "" {
		field, known := musicSortFields[raw]
		if !known {
			writeError(w, http.StatusBadRequest, musicBadSort)
			return query, false
		}
		query.sort = field
	}
	query.shuffleSeed = values.Get("shuffleSeed")
	if query.shuffleSeed != "" && (query.sort != "random" || !musicLibraryID.MatchString(query.shuffleSeed)) {
		writeError(w, http.StatusBadRequest, "invalid album shuffle seed")
		return query, false
	}

	return query, true
}

// libraryItems runs one of the two fixed library listing commands and keeps
// only the entries a family screen can actually use.
func (h *MusicHandler) libraryItems(ctx context.Context, session *musicSession, command string, query musicListQuery) ([]musicLibraryItem, error) {
	items, _, err := h.libraryBatch(ctx, session, command, query)
	return items, err
}

func (h *MusicHandler) libraryBatch(ctx context.Context, session *musicSession, command string, query musicListQuery) ([]musicLibraryItem, int, error) {
	var upstream []maLibraryItem
	args := map[string]any{
		"search": query.search,
		"limit":  query.limit,
		"offset": query.offset,
	}
	// library_items already means "the whole library" when the favorite filter
	// is absent, so an explicit false is a filter Music Assistant has to answer
	// rather than a default it can ignore. The flag is only sent when the
	// session actually asked for starred items, which keeps the browse listing
	// the smallest command that means "everything". The argument's name matters
	// as much as its value here: the upstream takes unknown keyword arguments
	// quietly, so a filter under a name it does not read answers with the
	// unfiltered listing rather than an error.
	if query.favorites {
		args["favorite"] = true
	}
	if query.sort != "" {
		args["order_by"] = query.sort
	}
	if err := session.client.Call(ctx, command, args, &upstream); err != nil {
		return nil, 0, err
	}

	items := make([]musicLibraryItem, 0, min(len(upstream), query.limit))
	for _, item := range upstream {
		// The ceiling is enforced here as well as upstream: Music Assistant
		// may answer a limit with more than it was asked for.
		if len(items) == query.limit {
			break
		}
		uri := strings.TrimSpace(item.URI)
		if mapped, ok := session.mapLibraryItem(item, uri); ok {
			items = append(items, mapped)
		}
	}
	return items, min(len(upstream), query.limit), nil
}

func (session *musicSession) mapLibraryItem(item maLibraryItem, uri string) (musicLibraryItem, bool) {
	name := clip(strings.TrimSpace(item.Name), musicMaxNameLen)
	if uri == "" || name == "" || !browserSafeURI(uri) {
		return musicLibraryItem{}, false
	}
	return musicLibraryItem{
		URI:      uri,
		Name:     name,
		Favorite: item.Favorite,
		Artwork:  session.browserArtwork(itemArtwork(session.client.Origin(), item)),
		Year:     item.Year,
		Artists:  artistNames(item.Artists),
	}, true
}

// artistNames keeps the credited names an album card prints as its second
// line. Blank entries are dropped and every name gets the same ceiling as any
// other upstream string, so a listing cannot smuggle an oversized value into a
// response. A listing with no usable credit returns nil rather than an empty
// slice, which is what leaves the field out of the JSON entirely.
func artistNames(upstream []maArtistRef) []string {
	names := make([]string, 0, len(upstream))
	for _, artist := range upstream {
		if name := clip(strings.TrimSpace(artist.Name), musicMaxNameLen); name != "" {
			names = append(names, name)
		}
	}
	if len(names) == 0 {
		return nil
	}
	return names
}

// libraryCount asks one listing how many items it holds in all. The count
// command spells its favorite filter favorite_only, which is not the name the
// listing command uses for the same filter, and it takes no search argument at
// all: a total can only ever describe the whole library, so a screen stops
// quoting one the moment the family starts searching.
func (h *MusicHandler) libraryCount(ctx context.Context, session *musicSession, command string, favorites bool) *int {
	args := map[string]any{}
	if favorites {
		args["favorite_only"] = true
	}
	var upstream int
	if err := session.client.Call(ctx, command, args, &upstream); err != nil || upstream < 0 {
		return nil
	}
	return &upstream
}

// availablePlayers reports the family's allowed speakers, default first. Names
// and availability come from one players/all listing, matched to the speakers
// this family is allowed to use. The listing is best-effort: a speaker it does
// not mention, or a listing that fails outright, is still listed and greyed out
// rather than failing the whole library. One listing costs the reload a single
// round trip however many speakers the family allows, where looking each speaker
// up on its own added one call per speaker and made an asleep one make other
// screens wait for it.
func (h *MusicHandler) availablePlayers(ctx context.Context, session *musicSession) []musicPlayerRef {
	var upstream []maPlayer
	// A failed listing leaves the slice empty, which reads as "no speaker
	// answered" and greys every one of them out.
	if err := session.client.Call(ctx, "players/all", nil, &upstream); err != nil {
		upstream = nil
	}
	known := make(map[string]maPlayer, len(upstream))
	for _, player := range upstream {
		if id := strings.TrimSpace(player.PlayerID); id != "" {
			known[id] = player
		}
	}

	players := make([]musicPlayerRef, 0, len(session.server.Players))
	for _, allowed := range session.server.Players {
		ref := musicPlayerRef{ID: allowed.PlayerID, Name: allowed.Name, Default: allowed.IsDefault}
		if found, listed := known[allowed.PlayerID]; listed {
			ref.Available = found.available()
			if name := clip(strings.TrimSpace(found.Name), musicMaxNameLen); name != "" {
				ref.Name = name
			}
		}
		if ref.Name == "" {
			ref.Name = allowed.PlayerID
		}
		players = append(players, ref)
	}
	return players
}
