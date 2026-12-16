package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"math"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/config"
	"github.com/sandershome/server/internal/service"
	"golang.org/x/sync/errgroup"
)

// Music Assistant is a whole media server with dozens of commands, but a
// family screen only ever needs four things: what can be played, what is
// playing now, play this, and do that to it. These routes keep that boundary:
// the browser names a library item and an action, never a Music Assistant
// command, a speaker that has not been allowlisted, or a remote stream.
const (
	// musicRequestTimeout bounds one browser request, including every Music
	// Assistant command it fans out to. The client alone would allow 30s per
	// round trip, which is far too long for a kiosk tap.
	musicRequestTimeout = 20 * time.Second

	// musicMaxBodyBytes caps a write body. A music command is a handful of
	// short strings, so anything larger is junk or an attack.
	musicMaxBodyBytes = 8 << 10

	// Library listings are bounded so one screen cannot ask Music Assistant to
	// page through the whole collection.
	musicDefaultLimit = 50
	musicMaxLimit     = 200
	musicMaxOffset    = 10_000
	musicMaxSearch    = 100

	// Output ceilings. Upstream strings are clipped rather than trusted.
	musicMaxURILen     = 512
	musicMaxNameLen    = 200
	musicMaxArtworkLen = 2048

	// musicArtworkProxySize is the thumbnail size asked of Music Assistant's
	// image proxy. It is one of the sizes that proxy accepts, and a grid of
	// covers does not need more than this.
	musicArtworkProxySize = 256
)

// Messages sent to the browser. They are deliberately generic: the upstream's
// own error text (paths, token fragments, stack traces) never travels to a
// family screen.
const (
	musicNotConfigured = "music is not configured"
	musicUpstreamDown  = "music service unavailable"
	musicBadCommand    = "invalid music command"
	musicBadOrigin     = "request must come from the app"
	musicBadSession    = "music is not available for this session"
	musicBadPlayer     = "that music player is not available"
	musicBadURI        = "uri must name a library playlist, album or artist"
	musicBadVolume     = "volume must be between 0 and 100"
	musicBadPosition   = "invalid playback position"
	musicTrackChanged  = "the track changed or cannot be seeked"
	musicBadAction     = "action must be play, pause, stop, next or previous"
	musicBadLimit      = "limit must be between 1 and 200"
	musicBadOffset     = "offset is out of range"
	musicBadSearch     = "search is too long"
	musicBadFavorites  = "favorites must be true or false"
	musicBadSort       = "sort must be title, added, played or random"
	musicNeedOne       = "send either an action or a volume"
	musicTooLarge      = "music command is too large"
	musicBadType       = "content-type must be application/json"
	musicNoPlayer      = "no music player is configured"

	// musicStateUnavailable is the state a family screen shows when the
	// speaker itself cannot be reached or is unplugged.
	musicStateUnavailable = "unavailable"
)

// musicQueueCommands binds each action the app may send to the one Music
// Assistant command that implements it. Seeking uses its own handler to check
// the current queue item, and other upstream commands are not exposed here.
var musicQueueCommands = map[string]string{
	"play":     "player_queues/play",
	"pause":    "player_queues/pause",
	"next":     "player_queues/next",
	"previous": "player_queues/previous",
	"stop":     "player_queues/stop",
}

// musicSortFields binds each sort a family screen may ask for to the order_by
// field Music Assistant's library listings accept. The map is fixed for the
// same reason the queue command map is: a query string cannot name an upstream
// column that was never offered, and a sort the upstream stops accepting fails
// here with a clear message rather than answering in an order nobody chose.
var musicSortFields = map[string]string{
	"title":  "sort_name",
	"added":  "timestamp_added",
	"played": "play_count",
	"random": "random",
}

// musicLibraryID is one Music Assistant library item id: a single path segment
// of id-safe characters, so nothing can smuggle in a second segment, a query
// or a remote host.
var musicLibraryID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$`)

// musicDevFrontends mirrors the development origins NewRouter adds to its CORS
// allowlist, so writes from the Vite dev server are not refused here. They are
// only trusted when MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS opts in: a production
// deployment must not accept a hard-coded localhost origin just because some
// developer's laptop happens to run a Vite server.
var musicDevFrontends = []string{"http://localhost:5173", "http://localhost:3000"}

// MusicHandler exposes a family's Music Assistant server to that family's own
// sessions and kiosks. The target is no longer an environment constant: each
// family configures its own server from Settings > Integrations > Music, and
// every request resolves that family's enabled entry before Music Assistant
// is touched. Reading the library and the now-playing card only needs
// music.view, which also puts the dock entry on screen; starting playback and
// changing the volume additionally need music.control, so a read-only session
// (a kid by default) can browse but cannot touch the speakers.
type MusicHandler struct {
	svc        *service.MusicService
	frontends  []string
	albumCache albumBatchCache
}

// musicSession is one request's resolved view of the family's music: its
// enabled Music Assistant entry and a client built from the stored URL and
// token. Resolution happens per request, so a change made on the Settings
// page takes effect on the next tap without restarting anything.
type musicSession struct {
	server *service.MusicServer
	client *service.MusicAssistantClient
}

// NewMusicHandler wires the routes to the stored per-family configuration. A
// family that has added no usable server - none at all, all disabled, or one
// missing its token - gets a disabled experience: the routes still answer, so
// the app can render a "music is off" state, but no command is ever sent
// upstream and playback is refused.
func NewMusicHandler(svc *service.MusicService, cfg *config.Config) *MusicHandler {
	h := &MusicHandler{svc: svc}
	if cfg == nil {
		return h
	}

	// The dev frontends only join the allowlist when the deployment opts in,
	// so a production origin list is exactly FrontendURL plus same-origin.
	origins := []string{strings.TrimSpace(cfg.FrontendURL)}
	if cfg.MusicAssistantAllowDevOrigins {
		origins = append(origins, musicDevFrontends...)
	}
	for _, origin := range origins {
		if origin != "" {
			h.frontends = append(h.frontends, origin)
		}
	}

	return h
}

// Routes mounts the music API under an already-authenticated router. Each
// endpoint still resolves the caller's family against its own configured
// server before Music Assistant is touched.
func (h *MusicHandler) Routes(r chi.Router) {
	r.Use(h.requireHousehold)

	r.Get("/library", h.GetLibrary)
	r.Get("/now-playing", h.GetNowPlaying)
	r.Get("/artwork", h.GetArtwork)
	r.Get("/album-cover/{id}", h.GetAlbumCover)
	r.With(auth.RequirePermission("settings.edit")).Put("/albums/{id}", h.PutAlbumOverride)
	r.With(auth.RequirePermission("music.control")).Post("/play", h.PostPlay)
	r.With(auth.RequirePermission("music.control")).Post("/control", h.PostControl)
	r.With(auth.RequirePermission("music.control")).Post("/seek", h.PostSeek)
}

// requireHousehold keeps the speaker behind the household: an ordinary user
// session, or a kiosk's own kiosk session. A kiosk device presenting an
// ordinary user session is still a device, not a person, and only the kiosk
// branch carries its identity. Which family owns a Music Assistant entry is
// settled by the per-family lookup in begin, so household membership is now
// "the session's family has a server", not a configured family id.
func (h *MusicHandler) requireHousehold(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user := auth.UserFromContext(r.Context())
		if user == nil {
			writeError(w, http.StatusForbidden, musicBadSession)
			return
		}
		if user.SessionType == "kiosk" {
			if user.Role != "kiosk" {
				writeError(w, http.StatusForbidden, musicBadSession)
				return
			}
		} else if user.SessionType != "user" || user.Role == "kiosk" {
			writeError(w, http.StatusForbidden, musicBadSession)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// begin resolves the caller's family music target: the enabled server that
// family added, and a client built from its stored URL and token. A family
// that added no server (or disabled every entry, or saved one without its
// key) gets the same "music is not configured" refusal the old missing
// environment produced, and no command is ever sent upstream.
func (h *MusicHandler) begin(w http.ResponseWriter, r *http.Request) (*musicSession, bool) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusForbidden, musicBadSession)
		return nil, false
	}

	server, err := h.svc.ServerForFamily(user.FamilyID)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusServiceUnavailable, musicNotConfigured)
		return nil, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "music settings unavailable")
		return nil, false
	}

	client, err := service.NewMusicAssistantClient(server.URL, server.Token)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, musicNotConfigured)
		return nil, false
	}
	return &musicSession{server: server, client: client}, true
}

// musicLibraryItem is one playlist, album or artist as the browser sees it:
// enough to label it and start it, nothing that identifies the upstream account.
type musicLibraryItem struct {
	URI             string `json:"uri"`
	Name            string `json:"name"`
	Favorite        bool   `json:"favorite"`
	Artwork         string `json:"artwork"`
	Hidden          bool   `json:"hidden,omitempty"`
	CustomCover     bool   `json:"customCover,omitempty"`
	OriginalArtwork string `json:"originalArtwork,omitempty"`
	// Year and Artists answer only for albums, where Music Assistant has them,
	// and are what gives an album card its second line. They are left out of
	// the response for playlists and artists rather than sent as blanks.
	Year    int      `json:"year,omitempty"`
	Artists []string `json:"artists,omitempty"`
}

// musicPlayerRef is one speaker a session may select.
type musicPlayerRef struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Default   bool   `json:"default"`
	Available bool   `json:"available"`
}

type musicLibraryResponse struct {
	Playlists       []musicLibraryItem `json:"playlists"`
	Albums          []musicLibraryItem `json:"albums"`
	Artists         []musicLibraryItem `json:"artists"`
	Players         []musicPlayerRef   `json:"players"`
	AlbumServerID   string             `json:"albumServerId,omitempty"`
	AlbumsTruncated bool               `json:"albumsTruncated,omitempty"`
	// Totals is how many items each listing holds in all, which is what lets a
	// screen head a section "24 items" and footer it "Showing 1-24 of 96"
	// instead of only what the current page happens to hold.
	Totals musicLibraryTotals `json:"totals"`
}

// musicLibraryTotals is the size of each library listing. A nil count means
// Music Assistant did not answer that count, which a screen reads as "no total
// to quote" rather than as a library that really is empty.
type musicLibraryTotals struct {
	Playlists *int `json:"playlists,omitempty"`
	Albums    *int `json:"albums,omitempty"`
	Artists   *int `json:"artists,omitempty"`
}

// musicNowPlaying is what a family screen shows for one player.
type musicNowPlaying struct {
	PlayerID    string `json:"playerId"`
	PlayerName  string `json:"playerName"`
	Track       string `json:"track"`
	Artist      string `json:"artist"`
	Artwork     string `json:"artwork"`
	State       string `json:"state"`
	Volume      *int   `json:"volume"`
	Available   bool   `json:"available"`
	QueueItemID string `json:"queueItemId,omitempty"`
	// Elapsed and Duration are whole seconds of the track the queue is on,
	// which is what a progress bar needs. Both stay zero while nothing is
	// loaded, so a screen can tell "just started" from "nothing playing".
	Elapsed  int `json:"elapsed"`
	Duration int `json:"duration"`
}

// musicCommandResponse confirms what was sent upstream. It never carries an
// upstream body or the bearer token.
type musicCommandResponse struct {
	Status   string `json:"status"`
	PlayerID string `json:"playerId"`
	Action   string `json:"action,omitempty"`
	URI      string `json:"uri,omitempty"`
	Volume   *int   `json:"volume,omitempty"`
}

// maLibraryItem mirrors the fields read from a Music Assistant library item.
// Everything else the upstream sends - provider ids, versions, local paths,
// playback statistics - is dropped rather than forwarded.
type maLibraryItem struct {
	URI      string  `json:"uri"`
	Name     string  `json:"name"`
	Favorite bool    `json:"favorite"`
	Image    maImage `json:"image"`
	// A slim summary listing carries no top-level picture at all: the
	// thumbnail it means for a list view lives under metadata.images.
	Metadata struct {
		Images []maImage `json:"images"`
	} `json:"metadata"`
	// An album listing answers with the year it was released and the artists
	// credited on it. Neither field appears on a playlist or artist listing, so
	// both stay at their zero value there.
	Year    int           `json:"year"`
	Artists []maArtistRef `json:"artists"`
}

// maArtistRef is one artist credited on a library item. Only the name is read:
// the ids and URIs are of no use to a card that already has a name to print.
type maArtistRef struct {
	Name string `json:"name"`
}

// maImage is one Music Assistant picture reference. Music Assistant has
// serialized an item's image three ways: a bare path or URL string on older
// builds, an object carrying the path plus how to reach it on current ones,
// and nothing at all on slim summary listings. All three land here, and none
// of them may fail a listing over a picture.
type maImage struct {
	Type               string
	Path               string
	Provider           string
	RemotelyAccessible bool
	ProxyID            string
}

func (m *maImage) UnmarshalJSON(data []byte) error {
	// The old spelling is a bare string; json also answers null here without
	// touching the target, so "no picture" arrives through this door too.
	var bare string
	if json.Unmarshal(data, &bare) == nil {
		m.Path = bare
		return nil
	}
	var shaped struct {
		Type               string `json:"type"`
		Path               string `json:"path"`
		Provider           string `json:"provider"`
		RemotelyAccessible bool   `json:"remotely_accessible"`
		ProxyID            string `json:"proxy_id"`
	}
	if err := json.Unmarshal(data, &shaped); err != nil {
		// A shape this code does not know is still an item worth listing:
		// report it pictureless rather than fail the whole library over it.
		return nil
	}
	*m = maImage{
		Type:               shaped.Type,
		Path:               shaped.Path,
		Provider:           shaped.Provider,
		RemotelyAccessible: shaped.RemotelyAccessible,
		ProxyID:            shaped.ProxyID,
	}
	return nil
}

// pickThumb returns the picture a list view should show from the images a
// slim summary listing carries: the thumbnail when one is named, otherwise
// the first image with something behind it.
func pickThumb(images []maImage) maImage {
	var first maImage
	for _, image := range images {
		if strings.TrimSpace(image.Path) == "" && image.ProxyID == "" {
			continue
		}
		if image.Type == "" || image.Type == "thumb" {
			return image
		}
		if first.Path == "" && first.ProxyID == "" {
			first = image
		}
	}
	return first
}

// maPlayer mirrors the player object Music Assistant answers players/get and
// players/all with. Availability and volume are pointers because older Music
// Assistant builds omit them, and "unknown" must not read as "off". Volume
// arrives as a JSON number, so a float reads both the whole percents current
// builds send and the 0.0-1.0 fractions older ones did.
type maPlayer struct {
	PlayerID    string   `json:"player_id"`
	Name        string   `json:"name"`
	Available   *bool    `json:"available"`
	VolumeLevel *float64 `json:"volume_level"`
}

func (p maPlayer) available() bool {
	return p.Available == nil || *p.Available
}

// volume reports the speaker's level as a FamOS percent, or nil when Music
// Assistant did not say one. A missing volume_level must not read as "0%"
// (which a family screen would render as muted), so the distinction travels
// as a pointer.
//
// Music Assistant reports volume_level as a whole percent between 0 and 100,
// which is the scale every FamOS surface - the slider, the readout and the
// control body - already uses. Older builds answered with a float between 0.0
// and 1.0 instead, so the scale is settled here, once, on the way in, and no
// other part of the handler has to know what upstream sent.
func (p maPlayer) volume() *int {
	if p.VolumeLevel == nil {
		return nil
	}
	level := maVolumePercent(*p.VolumeLevel)
	switch {
	case level < 0:
		level = 0
	case level > 100:
		level = 100
	}
	return &level
}

// maVolumePercent scales one Music Assistant volume_level to a FamOS percent.
// Current builds report whole percents, and a whole number is already one: a
// speaker at 1 % must read as 1 %, not as a fraction to be multiplied back up.
// Only a value with a fraction in it can be the old 0.0-1.0 scale, which no
// current build sends, so 0.42 still reads as 42 %.
func maVolumePercent(level float64) int {
	if level < 1.0 && level != math.Trunc(level) {
		return int(level*100 + 0.5)
	}
	return int(level + 0.5)
}

// maQueue mirrors player_queues/get_active_queue: the queue's state plus the
// item it is on.
type maQueue struct {
	QueueID     string       `json:"queue_id"`
	State       string       `json:"state"`
	ElapsedTime float64      `json:"elapsed_time"`
	CurrentItem *maQueueItem `json:"current_item"`
}

// maQueueItem is the track a queue is on. Music Assistant answers the queue
// item with its own display name, length and picture, and carries the full
// track one level down under media_item - where the artist is a list of
// credited names rather than the single string the queue item shows.
type maQueueItem struct {
	QueueItemID string  `json:"queue_item_id"`
	Name        string  `json:"name"`
	Duration    float64 `json:"duration"`
	Image       maImage `json:"image"`
	Media       struct {
		Name    string `json:"name"`
		Artists []struct {
			Name string `json:"name"`
		} `json:"artists"`
		Metadata struct {
			Images []maImage `json:"images"`
		} `json:"metadata"`
	} `json:"media_item"`
}

// title prefers the track's own name and falls back to the queue item's
// display name, which Music Assistant formats as "Artist - Title" when it has
// no full track to show. A screen would rather print that than nothing.
func (i *maQueueItem) title() string {
	if name := strings.TrimSpace(i.Media.Name); name != "" {
		return name
	}
	return strings.TrimSpace(i.Name)
}

// artist joins the credited artists the way a now-playing line reads them.
// A single-name credit needs no separator at all.
func (i *maQueueItem) artist() string {
	names := make([]string, 0, len(i.Media.Artists))
	for _, artist := range i.Media.Artists {
		if name := strings.TrimSpace(artist.Name); name != "" {
			names = append(names, name)
		}
	}
	return strings.Join(names, ", ")
}

// musicListQuery is the bounded library search a browser may ask for.
type musicListQuery struct {
	section      string
	search       string
	limit        int
	offset       int
	favorites    bool
	manageAlbums bool
	hiddenAlbums bool
	shuffleSeed  string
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

// GetNowPlaying reports one eligible speaker. players/get answers first: an
// asleep or unplugged speaker gets an explicit unavailable state instead of a
// queue command that would fail inside Music Assistant.
func (h *MusicHandler) GetNowPlaying(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	playerID, ok := h.selectedPlayer(w, session.server, r.URL.Query().Get("player"))
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	var upstream maPlayer
	if err := session.client.Call(ctx, "players/get", map[string]any{"player_id": playerID}, &upstream); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	now := musicNowPlaying{
		PlayerID:   playerID,
		PlayerName: clip(strings.TrimSpace(upstream.Name), musicMaxNameLen),
		State:      "idle",
		Volume:     upstream.volume(),
		Available:  upstream.available(),
	}
	if !now.Available {
		now.State = musicStateUnavailable
		writeJSON(w, http.StatusOK, now)
		return
	}

	// A queue command that fails here means the speaker has nothing queued:
	// the player itself already answered, so this is an idle screen rather
	// than an outage. The command is keyed by player_id: a queue id is the
	// same string today, but the command rejects anything else, and a wrong
	// name here reads as a silent idle speaker rather than an error.
	var queue maQueue
	if err := session.client.Call(ctx, "player_queues/get_active_queue", map[string]any{"player_id": playerID}, &queue); err == nil {
		now.State = normalizePlaybackState(queue.State)
		if item := queue.CurrentItem; item != nil {
			now.QueueItemID = item.QueueItemID
			now.Track = clip(item.title(), musicMaxNameLen)
			now.Artist = clip(item.artist(), musicMaxNameLen)
			now.Artwork = session.browserArtwork(queueArtwork(session.client.Origin(), *item))
			now.Elapsed, now.Duration = musicProgress(queue.ElapsedTime, item.Duration)
		}
	}

	writeJSON(w, http.StatusOK, now)
}

// normalizePlaybackState maps Music Assistant's states onto the small set the
// app renders. Anything unrecognised reads as idle rather than leaking an
// upstream enum into the UI.
func normalizePlaybackState(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "playing", "paused", "stopped", "idle":
		return strings.ToLower(strings.TrimSpace(raw))
	default:
		return "idle"
	}
}

// musicProgress turns the queue's running clock and the current track's length
// into the whole seconds a progress bar works in. Music Assistant keeps
// counting a little past the end of a track, so a clock that has run past the
// length is pulled back to it; a length of zero means nothing is loaded, and
// then the bar stays empty rather than dividing by nothing.
func musicProgress(elapsed, duration float64) (int, int) {
	total := int(duration)
	if total < 0 {
		total = 0
	}
	if total == 0 {
		return 0, 0
	}
	run := int(elapsed)
	if run < 0 {
		run = 0
	}
	if run > total {
		run = total
	}
	return run, total
}

// PostPlay starts a library playlist, album or artist on an allowlisted
// speaker. The upstream command is fixed to player_queues/play_media; the
// browser supplies only a library URI and, optionally, which allowlisted
// speaker should play it.
func (h *MusicHandler) PostPlay(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}

	var req struct {
		URI    string `json:"uri"`
		Player string `json:"player"`
	}
	if !h.decodeCommand(w, r, &req) {
		return
	}
	uri, ok := h.libraryMediaURI(w, req.URI)
	if !ok {
		return
	}
	playerID, ok := h.selectedPlayer(w, session.server, req.Player)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	// Music Assistant keys a queue by its player id, and play_media takes the
	// media as a list of URIs.
	args := map[string]any{"queue_id": playerID, "media": []string{uri}}
	if err := session.client.Call(ctx, "player_queues/play_media", args, nil); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, URI: uri})
}

// PostControl runs one queue action, or one volume change, on the selected
// speaker. Exactly one of the two is accepted per request, so a single tap
// maps to a single upstream command.
func (h *MusicHandler) PostControl(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}

	var req struct {
		Action string `json:"action"`
		Player string `json:"player"`
		Volume *int   `json:"volume"`
	}
	if !h.decodeCommand(w, r, &req) {
		return
	}

	action := strings.ToLower(strings.TrimSpace(req.Action))
	if (action == "") == (req.Volume == nil) {
		writeError(w, http.StatusBadRequest, musicNeedOne)
		return
	}
	if req.Volume != nil && (*req.Volume < 0 || *req.Volume > 100) {
		writeError(w, http.StatusBadRequest, musicBadVolume)
		return
	}
	command, isAction := musicQueueCommands[action]
	if action != "" && !isAction {
		writeError(w, http.StatusBadRequest, musicBadAction)
		return
	}

	playerID, ok := h.selectedPlayer(w, session.server, req.Player)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	if req.Volume != nil {
		volume := *req.Volume
		// players/cmd/volume_set takes volume_level as a whole number between 0
		// and 100 - the same scale players/get answers with and the same one the
		// family slider works in - so the percent goes upstream unchanged. It
		// must stay a whole number: Music Assistant clamps the value it is given
		// rather than rejecting it, so a fraction like 0.42 would set the speaker
		// to well under one percent and leave it playing almost silently.
		args := map[string]any{"player_id": playerID, "volume_level": volume}
		if err := session.client.Call(ctx, "players/cmd/volume_set", args, nil); err != nil {
			writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
			return
		}
		writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, Volume: &volume})
		return
	}

	args := map[string]any{"queue_id": playerID}
	if err := session.client.Call(ctx, command, args, nil); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, Action: action})
}

// PostSeek checks the displayed item against the active queue before seeking.
// Music Assistant's seek is queue-scoped, so this is a best-effort check: an
// automatic track transition can still occur between the lookup and the seek.
func (h *MusicHandler) PostSeek(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	var req struct {
		Player      string `json:"player"`
		QueueItemID string `json:"queueItemId"`
		Position    *int   `json:"position"`
	}
	if !h.decodeCommand(w, r, &req) {
		return
	}
	if req.Position == nil || *req.Position < 0 || req.QueueItemID == "" {
		writeError(w, http.StatusBadRequest, musicBadPosition)
		return
	}
	playerID, ok := h.selectedPlayer(w, session.server, req.Player)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()
	var queue maQueue
	if err := session.client.Call(ctx, "player_queues/get_active_queue", map[string]any{"player_id": playerID}, &queue); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}
	state := normalizePlaybackState(queue.State)
	item := queue.CurrentItem
	// Music Assistant seek starts playback, so only offer it on a playing queue.
	if queue.QueueID == "" || item == nil || item.QueueItemID != req.QueueItemID || item.Duration <= 0 || state != "playing" {
		writeError(w, http.StatusConflict, musicTrackChanged)
		return
	}
	if float64(*req.Position) > item.Duration {
		writeError(w, http.StatusBadRequest, musicBadPosition)
		return
	}
	if err := session.client.Call(ctx, "player_queues/seek", map[string]any{"queue_id": queue.QueueID, "position": *req.Position}, nil); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}
	writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, Action: "seek"})
}

// selectedPlayer maps the speaker a session asked for onto the family's
// allowlist. An empty request means the entry's default speaker; anything else
// has to be an explicitly allowed alternative, so a browser cannot drive an
// arbitrary speaker by guessing ids.
func (h *MusicHandler) selectedPlayer(w http.ResponseWriter, server *service.MusicServer, requested string) (string, bool) {
	requested = strings.TrimSpace(requested)
	if requested == "" {
		id := server.DefaultPlayerID()
		if id == "" {
			writeError(w, http.StatusServiceUnavailable, musicNoPlayer)
			return "", false
		}
		return id, true
	}
	for _, player := range server.Players {
		if player.PlayerID == requested {
			return requested, true
		}
	}
	writeError(w, http.StatusForbidden, musicBadPlayer)
	return "", false
}

// libraryMediaURI accepts only a Music Assistant library playlist, album or
// artist - exactly the three collections the page lists, so every card's play
// button is accepted. Remote URLs are rejected outright: a family screen must
// not be pointed at whatever stream a text box picked up, and only the
// household library is allowed to reach play_media. The three names are also
// what Music Assistant puts in the uris it emits for its own library items,
// so an album uri is a form its play_media already resolves.
func (h *MusicHandler) libraryMediaURI(w http.ResponseWriter, raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	parsed, err := url.Parse(trimmed)
	if trimmed == "" || len(trimmed) > musicMaxURILen || err != nil ||
		parsed.Scheme != "library" || parsed.Host == "" || parsed.Port() != "" ||
		parsed.User != nil || parsed.RawQuery != "" || parsed.ForceQuery || parsed.Fragment != "" {
		writeError(w, http.StatusBadRequest, musicBadURI)
		return "", false
	}

	kind := strings.ToLower(parsed.Host)
	if kind != "playlist" && kind != "album" && kind != "artist" {
		writeError(w, http.StatusBadRequest, musicBadURI)
		return "", false
	}
	id := strings.Trim(parsed.Path, "/")
	if !musicLibraryID.MatchString(id) {
		writeError(w, http.StatusBadRequest, musicBadURI)
		return "", false
	}

	// Rebuilt from the pieces, so what was validated is exactly what is sent.
	return "library://" + kind + "/" + id, true
}

// decodeCommand enforces the write contract: a same-origin browser, a JSON
// body, a small body, and one object with no unknown fields. The last part
// matters most - it is what stops a caller from adding a field that changes
// what Music Assistant does.
func (h *MusicHandler) decodeCommand(w http.ResponseWriter, r *http.Request, target any) bool {
	return h.decodeMusicJSON(w, r, target, musicMaxBodyBytes)
}

func (h *MusicHandler) decodeMusicJSON(w http.ResponseWriter, r *http.Request, target any, maxBytes int64) bool {
	if !h.trustedOrigin(w, r) {
		return false
	}

	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, musicBadType)
		return false
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, musicTooLarge)
			return false
		}
		writeError(w, http.StatusBadRequest, musicBadCommand)
		return false
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		writeError(w, http.StatusBadRequest, musicBadCommand)
		return false
	}
	return true
}

// trustedOrigin is the CSRF gate for writes. The app is served by this server,
// so a real request carries this request's own origin; the extra entries
// mirror the CORS allowlist in NewRouter so the development frontend can still
// drive the speaker. Anything else - a form on someone else's site, a script
// from an unknown host - is refused before the body is read.
func (h *MusicHandler) trustedOrigin(w http.ResponseWriter, r *http.Request) bool {
	origin := strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
	if origin == "" {
		writeError(w, http.StatusForbidden, musicBadOrigin)
		return false
	}
	if origin == strings.TrimRight(publicOrigin(r), "/") {
		return true
	}
	for _, allowed := range h.frontends {
		if origin == strings.TrimRight(allowed, "/") {
			return true
		}
	}
	writeError(w, http.StatusForbidden, musicBadOrigin)
	return false
}

// safeArtwork turns an upstream image reference into a URL the browser may
// load. Music Assistant returns either an absolute provider URL or a path on
// its own origin; both are rebuilt from parsed pieces so credentials,
// fragments and odd schemes (javascript:, data:) cannot ride along. Anything
// that is not a plain http(s) address is dropped. The origin is the family's
// configured Music Assistant address, used to expand a root-relative artwork
// path onto the right host.
func safeArtwork(origin, raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > musicMaxArtworkLen || strings.ContainsAny(value, " \t\r\n") {
		return ""
	}
	// A root-relative path is Music Assistant's own artwork route. A
	// protocol-relative one would inherit whatever scheme the page happens to
	// use, so it is refused rather than guessed at.
	if strings.HasPrefix(value, "/") && !strings.HasPrefix(value, "//") && origin != "" {
		value = origin + value
	}

	parsed, err := url.Parse(value)
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") ||
		parsed.Host == "" || parsed.User != nil || strings.Contains(parsed.Host, "@") {
		return ""
	}

	// Only the address itself survives: scheme, host, path and a query with
	// any credentials stripped. The fragment is dropped because it never
	// reaches the image server anyway.
	return (&url.URL{Scheme: parsed.Scheme, Host: parsed.Host, Path: parsed.Path, RawQuery: stripArtworkQuery(parsed.RawQuery)}).String()
}

// Browsers on the public HTTPS site cannot load covers from a private HTTP
// Music Assistant. Keep public provider images direct, but relay the configured
// server's image routes through FamOS. The signature binds the exact resource
// to this household's current connection; the endpoint is not a general proxy.
func (s *musicSession) browserArtwork(raw string) string {
	origin := s.client.Origin()
	if !strings.HasPrefix(raw, origin+"/") {
		return raw
	}
	path := strings.TrimPrefix(raw, origin)
	if !musicArtworkPath(path) {
		return ""
	}
	return "/api/music/artwork?" + (url.Values{
		"image": {path}, "sig": {base64.RawURLEncoding.EncodeToString(s.artworkSignature(path))},
	}).Encode()
}

func musicArtworkPath(path string) bool {
	u, err := url.ParseRequestURI(path)
	if err != nil || len(path) > 8192 || u.IsAbs() || u.Host != "" || strings.ContainsAny(u.Path, "\\%") {
		return false
	}
	for _, part := range strings.Split(u.Path, "/") {
		if part == ".." || part == "." {
			return false
		}
	}
	return u.Path == "/imageproxy" || strings.HasPrefix(u.Path, "/imageproxy/") || strings.HasPrefix(u.Path, "/image/")
}

func (s *musicSession) artworkSignature(path string) []byte {
	mac := hmac.New(sha256.New, []byte(s.server.Token))
	io.WriteString(mac, "famos-music-artwork-v1\x00"+s.server.ID+"\x00"+s.client.Origin()+"\x00"+path)
	return mac.Sum(nil)
}

var musicArtworkClient = &http.Client{
	Timeout:       5 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (h *MusicHandler) GetArtwork(w http.ResponseWriter, r *http.Request) {
	session, ok := h.begin(w, r)
	if !ok {
		return
	}
	path := r.URL.Query().Get("image")
	sig, err := base64.RawURLEncoding.DecodeString(r.URL.Query().Get("sig"))
	if err != nil || !musicArtworkPath(path) || !hmac.Equal(sig, session.artworkSignature(path)) {
		http.NotFound(w, r)
		return
	}
	req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, session.client.Origin()+path, nil)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	// Music Assistant's image routes need neither the connection token nor the
	// browser's cookies. Never forward upstream headers, redirects or errors.
	resp, err := musicArtworkClient.Do(req)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer resp.Body.Close()
	const maxCoverBytes = 2 << 20
	if resp.StatusCode != http.StatusOK || resp.ContentLength > maxCoverBytes {
		http.NotFound(w, r)
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxCoverBytes+1))
	if err != nil || len(body) > maxCoverBytes {
		http.NotFound(w, r)
		return
	}
	contentType := http.DetectContentType(body)
	switch contentType {
	case "image/jpeg", "image/png", "image/gif", "image/webp":
	default:
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=1800")
	w.Write(body)
}

// artworkSafeParams are the only query parameter names that may travel to
// the browser on an artwork URL: names that pick a rendering (size, format,
// version), never a credential. The list is deliberately an allowlist rather
// than a blocklist of credential names. Providers sign artwork URLs with
// whatever parameter names they like - S3 presigned URLs use x-amz-*, Google
// signed URLs use x-goog-*, Azure shared access signatures use short names
// like se, st and sig - and a blocklist can only name the shapes it has
// already met. AC14 promises no credentials reach a family screen, so an
// unseen parameter is dropped rather than trusted: the worst case is artwork
// that loads at its default rendering, never a secret in the open.
var artworkSafeParams = map[string]bool{
	"size": true, "format": true, "fm": true, "version": true, "v": true, "ver": true,
	"width": true, "w": true, "height": true, "h": true, "quality": true, "q": true,
	"dpr": true, "fit": true, "crop": true, "auto": true, "webp": true,
	"thumbnail": true, "thumb": true, "resolution": true, "res": true,
}

// stripArtworkQuery keeps only the parameters known to pick a rendering. A
// query that parses cleanly keeps its safe parameters, whatever the rest of
// it carried; one that does not parse at all is dropped outright.
func stripArtworkQuery(raw string) string {
	if raw == "" {
		return ""
	}
	values, err := url.ParseQuery(raw)
	if err != nil {
		return ""
	}
	safe := url.Values{}
	for name, held := range values {
		if artworkSafeParams[strings.ToLower(name)] {
			safe[name] = held
		}
	}
	if len(safe) == 0 {
		return ""
	}
	return safe.Encode()
}

// itemArtwork is the picture a family screen can load for one library item:
// the item's own image first, then the thumbnail a slim summary listing
// keeps under its metadata instead.
func itemArtwork(origin string, item maLibraryItem) string {
	if artwork := artworkURL(origin, item.Image); artwork != "" {
		return artwork
	}
	return artworkURL(origin, pickThumb(item.Metadata.Images))
}

// queueArtwork is the now-playing picture: the queue item's own image first,
// then the thumbnail the full track under media_item carries, whichever one
// Music Assistant filled in.
func queueArtwork(origin string, item maQueueItem) string {
	if artwork := artworkURL(origin, item.Image); artwork != "" {
		return artwork
	}
	return artworkURL(origin, pickThumb(item.Media.Metadata.Images))
}

// artworkURL turns one Music Assistant image reference into a URL the
// browser may load without a token. Music Assistant has handed out pictures
// three ways across its versions, and each needs its own answer.
func artworkURL(origin string, image maImage) string {
	path := strings.TrimSpace(image.Path)
	// Prefer an opaque proxy ID for covers that would otherwise require
	// a plain HTTP fetch or whose path is not directly browser-loadable.
	if origin != "" && image.ProxyID != "" && (!image.RemotelyAccessible || !strings.HasPrefix(path, "https://")) {
		return origin + "/imageproxy/" + url.PathEscape(image.ProxyID) +
			"?size=" + strconv.Itoa(musicArtworkProxySize)
	}
	if path == "" {
		return ""
	}
	// A remotely accessible image answers on its own; safeArtwork still
	// strips credentials and refuses odd schemes off it.
	if image.RemotelyAccessible {
		return safeArtwork(origin, path)
	}
	if origin == "" {
		return ""
	}
	// Older builds carry no id. A path on Music Assistant's own address is
	// its preview route, which it serves directly.
	if strings.HasPrefix(path, "/") && !strings.HasPrefix(path, "//") {
		return safeArtwork(origin, path)
	}
	// A provider URL the build never marked reachable - signed, expiring,
	// or simply unreachable from a family screen - only Music Assistant can
	// fetch, so it travels through the legacy proxy form, where the path is
	// encoded twice. A bare URL with no provider named beside it is the old
	// string spelling, which the upstream only ever used for loadable
	// addresses.
	if strings.HasPrefix(path, "http://") || strings.HasPrefix(path, "https://") {
		if image.Provider == "" {
			return safeArtwork(origin, path)
		}
		return origin + "/imageproxy?path=" + url.QueryEscape(url.QueryEscape(path)) +
			"&provider=" + url.QueryEscape(image.Provider) +
			"&size=" + strconv.Itoa(musicArtworkProxySize)
	}
	return ""
}

// musicUnsafeURISchemes name schemes that execute or embed rather than
// identify a resource. They must never reach the browser as an item uri.
var musicUnsafeURISchemes = map[string]bool{
	"javascript": true, "vbscript": true, "data": true, "file": true, "blob": true, "about": true,
}

// browserSafeURI keeps an upstream URI to something a browser can be handed
// without surprise: a short scheme-prefixed address with no credentials,
// fragment or whitespace. Library URIs, https addresses and opaque provider
// ids (spotify:track:123, which Music Assistant emits for provider items)
// all qualify; a bare path, a javascript: pseudo-URL or a runaway string
// does not. Playback still accepts only library:// uris, so a provider item
// can be listed and labelled but never sent to play_media.
func browserSafeURI(raw string) bool {
	if len(raw) > musicMaxURILen || strings.ContainsAny(raw, " \t\r\n\"'<>\\") {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme == "" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	if musicUnsafeURISchemes[strings.ToLower(parsed.Scheme)] {
		return false
	}
	// Either a scheme-prefixed address with a host (library://playlist/1) or
	// an opaque provider id without one (spotify:track:123). A bare path or
	// a scheme-relative //host/path has no scheme and was refused above.
	return parsed.Host != "" || parsed.Opaque != ""
}

// clip bounds an upstream string without cutting a multi-byte character in
// half, so one runaway name cannot bloat every library response.
func clip(value string, max int) string {
	if utf8.RuneCountInString(value) <= max {
		return value
	}
	return string([]rune(value)[:max]) + "…"
}
