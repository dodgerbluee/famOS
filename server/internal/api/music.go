package api

import (
	"context"
	"encoding/json"
	"errors"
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
	musicBadURI        = "uri must name a library playlist or artist"
	musicBadVolume     = "volume must be between 0 and 100"
	musicBadAction     = "action must be play, pause, next or previous"
	musicBadLimit      = "limit must be between 1 and 200"
	musicBadOffset     = "offset is out of range"
	musicBadSearch     = "search is too long"
	musicBadFavorites  = "favorites must be true or false"
	musicNeedOne       = "send either an action or a volume"
	musicTooLarge      = "music command is too large"
	musicBadType       = "content-type must be application/json"
	musicNoPlayer      = "no music player is configured"

	// musicStateUnavailable is the state a family screen shows when the
	// speaker itself cannot be reached or is unplugged.
	musicStateUnavailable = "unavailable"
)

// musicQueueCommands binds each action the app may send to the one Music
// Assistant command that implements it. Because the map is fixed, a caller
// cannot reach seek, power, pause_all or anything else the upstream offers.
var musicQueueCommands = map[string]string{
	"play":     "player_queues/play",
	"pause":    "player_queues/pause",
	"next":     "player_queues/next",
	"previous": "player_queues/previous",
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

// MusicHandler exposes the household's Music Assistant server to the family's
// own sessions and to the one approved kitchen kiosk.
type MusicHandler struct {
	client        *service.MusicAssistantClient
	familyID      string
	kioskMemberID string
	defaultPlayer string
	playerIDs     []string
	frontends     []string
}

// NewMusicHandler wires the routes to the prepared Music Assistant config. A
// missing or unusable URL or token leaves the handler disabled: the routes
// still answer, so the app can render a "music is off" state, but no command
// is ever sent upstream and playback is refused.
func NewMusicHandler(cfg *config.Config) *MusicHandler {
	h := &MusicHandler{}
	if cfg == nil {
		return h
	}

	h.familyID = strings.TrimSpace(cfg.MusicAssistantFamilyID)
	h.kioskMemberID = strings.TrimSpace(cfg.MusicAssistantKioskID)
	h.defaultPlayer = strings.TrimSpace(cfg.MusicAssistantPlayerID)

	if client, err := service.NewMusicAssistantClient(cfg.MusicAssistantURL, cfg.MusicAssistantToken); err == nil {
		h.client = client
	}

	// The living-room player is first and always implied; every other speaker
	// is reachable only when a session asks for it by its exact id.
	seen := make(map[string]bool, len(cfg.MusicAssistantAllowedPlayers)+1)
	for _, id := range append([]string{h.defaultPlayer}, cfg.MusicAssistantAllowedPlayers...) {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		h.playerIDs = append(h.playerIDs, id)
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
// endpoint still checks the session against the configured family, and kiosks
// against the one approved kitchen device, before Music Assistant is touched.
// Reading the library and the now-playing card only needs music.view, which
// also puts the dock entry on screen; starting playback and changing the
// volume additionally need music.control, so a read-only session (a kid by
// default) can browse but cannot touch the speakers.
func (h *MusicHandler) Routes(r chi.Router) {
	r.Use(h.requireHousehold)

	r.Get("/library", h.GetLibrary)
	r.Get("/now-playing", h.GetNowPlaying)
	r.With(auth.RequirePermission("music.control")).Post("/play", h.PostPlay)
	r.With(auth.RequirePermission("music.control")).Post("/control", h.PostControl)
}

// requireHousehold keeps the speaker behind the household: an ordinary user
// session from the configured family, or the approved kitchen kiosk's own
// kiosk session. Everything else - another family, another kiosk, a kiosk
// presenting a user session - is refused without a single upstream command.
func (h *MusicHandler) requireHousehold(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !h.sessionAllowed(r.Context()) {
			writeError(w, http.StatusForbidden, musicBadSession)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (h *MusicHandler) sessionAllowed(ctx context.Context) bool {
	user := auth.UserFromContext(ctx)
	if user == nil || h.familyID == "" || user.FamilyID != h.familyID {
		return false
	}
	if user.SessionType == "kiosk" {
		return user.Role == "kiosk" && h.kioskMemberID != "" && user.MemberID == h.kioskMemberID
	}
	// A kiosk device presenting an ordinary user session is still a device,
	// not a person, and only the kiosk branch above carries its identity.
	return user.SessionType == "user" && user.Role != "kiosk"
}

// refuseDisabled answers the request when the household has no usable Music
// Assistant target, so no endpoint can post commands at an empty origin.
func (h *MusicHandler) refuseDisabled(w http.ResponseWriter) bool {
	if h.client == nil {
		writeError(w, http.StatusServiceUnavailable, musicNotConfigured)
		return false
	}
	return true
}

// musicLibraryItem is one playlist or artist as the browser sees it: enough to
// label it and start it, nothing that identifies the upstream account.
type musicLibraryItem struct {
	URI      string `json:"uri"`
	Name     string `json:"name"`
	Favorite bool   `json:"favorite"`
	Artwork  string `json:"artwork"`
}

// musicPlayerRef is one speaker a session may select.
type musicPlayerRef struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Default   bool   `json:"default"`
	Available bool   `json:"available"`
}

type musicLibraryResponse struct {
	Playlists []musicLibraryItem `json:"playlists"`
	Artists   []musicLibraryItem `json:"artists"`
	Players   []musicPlayerRef   `json:"players"`
}

// musicNowPlaying is what a family screen shows for one player.
type musicNowPlaying struct {
	PlayerID   string `json:"playerId"`
	PlayerName string `json:"playerName"`
	Track      string `json:"track"`
	Artist     string `json:"artist"`
	Artwork    string `json:"artwork"`
	State      string `json:"state"`
	Volume     *int   `json:"volume"`
	Available  bool   `json:"available"`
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
	URI      string `json:"uri"`
	Name     string `json:"name"`
	Favorite bool   `json:"favorite"`
	Image    string `json:"image"`
}

// maPlayer mirrors players/get. Availability and volume are pointers because
// older Music Assistant builds omit them, and "unknown" must not read as
// "off". Volume arrives as a JSON number, so a float keeps 0.42 valid.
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
// Music Assistant reports volume_level as a float between 0.0 and 1.0, while
// every FamOS surface - the slider, the readout and the control body - is a
// whole percent between 0 and 100. The scale is settled here, once, on the way
// in, so no other part of the handler has to know what upstream sent.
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
// A value at or below 1.0 is the upstream fraction scale, so 0.42 reads as
// 42%. Anything above 1.0 can only be a percent already - a fraction of a
// whole never exceeds 1.0 - and is rounded rather than multiplied back up.
func maVolumePercent(level float64) int {
	if level <= 1.0 {
		return int(level*100 + 0.5)
	}
	return int(level + 0.5)
}

// maQueue mirrors player_queues/get_active_queue: the queue's state plus the
// item it is on.
type maQueue struct {
	QueueID     string       `json:"queue_id"`
	State       string       `json:"state"`
	CurrentItem *maQueueItem `json:"current_item"`
}

type maQueueItem struct {
	Image string `json:"image"`
	Media struct {
		Name   string `json:"name"`
		Artist string `json:"artist"`
		Image  string `json:"image"`
	} `json:"media"`
}

// musicListQuery is the bounded library search a browser may ask for.
type musicListQuery struct {
	search    string
	limit     int
	offset    int
	favorites bool
}

// GetLibrary answers the family screens with playlists, artists and the
// speakers they may pick. Two fixed upstream commands fetch the library and
// the player list comes from the configured allowlist, annotated best-effort;
// the three reads run concurrently.
func (h *MusicHandler) GetLibrary(w http.ResponseWriter, r *http.Request) {
	if !h.refuseDisabled(w) {
		return
	}
	query, ok := h.libraryQuery(w, r)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	// The library is three independent upstream reads. Fanning them out keeps
	// one reload inside the two-second budget AC13 asks for even when Music
	// Assistant answers slowly; walked one by one, every round trip would add
	// itself to the wait before a screen can show anything.
	var (
		playlists []musicLibraryItem
		artists   []musicLibraryItem
		players   []musicPlayerRef
	)
	group, gctx := errgroup.WithContext(ctx)
	group.Go(func() error {
		var err error
		playlists, err = h.libraryItems(gctx, "music/playlists/library_items", query)
		return err
	})
	group.Go(func() error {
		var err error
		artists, err = h.libraryItems(gctx, "music/artists/library_items", query)
		return err
	})
	group.Go(func() error {
		players = h.availablePlayers(gctx)
		return nil
	})
	if err := group.Wait(); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	writeJSON(w, http.StatusOK, musicLibraryResponse{
		Playlists: playlists,
		Artists:   artists,
		Players:   players,
	})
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

	return query, true
}

// libraryItems runs one of the two fixed library listing commands and keeps
// only the entries a family screen can actually use.
func (h *MusicHandler) libraryItems(ctx context.Context, command string, query musicListQuery) ([]musicLibraryItem, error) {
	var upstream []maLibraryItem
	args := map[string]any{
		"search": query.search,
		"limit":  query.limit,
		"offset": query.offset,
	}
	// library_items already means "the whole library" when favorites_only is
	// absent, so an explicit false is a filter Music Assistant has to answer
	// rather than a default it can ignore. The flag is only sent when the
	// session actually asked for starred items, which keeps the browse listing
	// the smallest command that means "everything".
	if query.favorites {
		args["favorites_only"] = true
	}
	if err := h.client.Call(ctx, command, args, &upstream); err != nil {
		return nil, err
	}

	items := make([]musicLibraryItem, 0, min(len(upstream), query.limit))
	for _, item := range upstream {
		// The ceiling is enforced here as well as upstream: Music Assistant
		// may answer a limit with more than it was asked for.
		if len(items) == query.limit {
			break
		}
		uri := strings.TrimSpace(item.URI)
		name := clip(strings.TrimSpace(item.Name), musicMaxNameLen)
		if uri == "" || name == "" || !browserSafeURI(uri) {
			continue
		}
		items = append(items, musicLibraryItem{
			URI:      uri,
			Name:     name,
			Favorite: item.Favorite,
			Artwork:  h.safeArtwork(item.Image),
		})
	}
	return items, nil
}

// availablePlayers reports the allowlisted speakers, default first. Names and
// availability come from players/get on a best-effort basis: a speaker that
// cannot be reached is still listed, greyed out, rather than failing the whole
// library. The lookups run in parallel so one asleep speaker cannot serialise
// behind another and push the library reload past its latency budget.
func (h *MusicHandler) availablePlayers(ctx context.Context) []musicPlayerRef {
	players := make([]musicPlayerRef, len(h.playerIDs))
	var group errgroup.Group
	for i, id := range h.playerIDs {
		group.Go(func() error {
			ref := musicPlayerRef{ID: id, Name: id, Default: id == h.defaultPlayer}

			var upstream maPlayer
			if err := h.client.Call(ctx, "players/get", map[string]any{"player_id": id}, &upstream); err == nil {
				ref.Available = upstream.available()
				if name := clip(strings.TrimSpace(upstream.Name), musicMaxNameLen); name != "" {
					ref.Name = name
				}
			}

			players[i] = ref
			return nil
		})
	}
	_ = group.Wait()
	return players
}

// GetNowPlaying reports one eligible speaker. players/get answers first: an
// asleep or unplugged speaker gets an explicit unavailable state instead of a
// queue command that would fail inside Music Assistant.
func (h *MusicHandler) GetNowPlaying(w http.ResponseWriter, r *http.Request) {
	if !h.refuseDisabled(w) {
		return
	}
	playerID, ok := h.selectedPlayer(w, r.URL.Query().Get("player"))
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	var upstream maPlayer
	if err := h.client.Call(ctx, "players/get", map[string]any{"player_id": playerID}, &upstream); err != nil {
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
	// than an outage.
	var queue maQueue
	if err := h.client.Call(ctx, "player_queues/get_active_queue", map[string]any{"queue_id": playerID}, &queue); err == nil {
		now.State = normalizePlaybackState(queue.State)
		if item := queue.CurrentItem; item != nil {
			now.Track = clip(strings.TrimSpace(item.Media.Name), musicMaxNameLen)
			now.Artist = clip(strings.TrimSpace(item.Media.Artist), musicMaxNameLen)
			now.Artwork = h.safeArtwork(firstNonEmpty(item.Image, item.Media.Image))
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

// PostPlay starts a library playlist or artist on an allowlisted speaker. The
// upstream command is fixed to player_queues/play_media; the browser supplies
// only a library URI and, optionally, which allowlisted speaker should play it.
func (h *MusicHandler) PostPlay(w http.ResponseWriter, r *http.Request) {
	if !h.refuseDisabled(w) {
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
	playerID, ok := h.selectedPlayer(w, req.Player)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	// Music Assistant keys a queue by its player id, and play_media takes the
	// media as a list of URIs.
	args := map[string]any{"queue_id": playerID, "media": []string{uri}}
	if err := h.client.Call(ctx, "player_queues/play_media", args, nil); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, URI: uri})
}

// PostControl runs one queue action, or one volume change, on the selected
// speaker. Exactly one of the two is accepted per request, so a single tap
// maps to a single upstream command.
func (h *MusicHandler) PostControl(w http.ResponseWriter, r *http.Request) {
	if !h.refuseDisabled(w) {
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

	playerID, ok := h.selectedPlayer(w, req.Player)
	if !ok {
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), musicRequestTimeout)
	defer cancel()

	if req.Volume != nil {
		volume := *req.Volume
		// players/cmd/volume_set takes volume_level as a float between 0.0 and
		// 1.0, the same scale players/get answers with; the family slider works
		// in whole percents. Only the upstream command is converted - the
		// response keeps echoing the percent the browser sent.
		args := map[string]any{"player_id": playerID, "volume_level": float64(volume) / 100}
		if err := h.client.Call(ctx, "players/cmd/volume_set", args, nil); err != nil {
			writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
			return
		}
		writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, Volume: &volume})
		return
	}

	args := map[string]any{"queue_id": playerID}
	if err := h.client.Call(ctx, command, args, nil); err != nil {
		writeError(w, http.StatusServiceUnavailable, musicUpstreamDown)
		return
	}

	writeJSON(w, http.StatusOK, musicCommandResponse{Status: "ok", PlayerID: playerID, Action: action})
}

// selectedPlayer maps the speaker a session asked for onto the allowlist. An
// empty request means the configured living-room player; anything else has to
// be an explicitly allowlisted alternative, so a browser cannot drive an
// arbitrary speaker by guessing ids.
func (h *MusicHandler) selectedPlayer(w http.ResponseWriter, requested string) (string, bool) {
	requested = strings.TrimSpace(requested)
	if requested == "" {
		if h.defaultPlayer == "" {
			writeError(w, http.StatusServiceUnavailable, musicNoPlayer)
			return "", false
		}
		return h.defaultPlayer, true
	}
	for _, id := range h.playerIDs {
		if id == requested {
			return requested, true
		}
	}
	writeError(w, http.StatusForbidden, musicBadPlayer)
	return "", false
}

// libraryMediaURI accepts only a Music Assistant library playlist or artist.
// Remote URLs are rejected outright: a family screen must not be pointed at
// whatever stream a text box picked up, and only the household library is
// allowed to reach play_media.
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
	if kind != "playlist" && kind != "artist" {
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
	if !h.trustedOrigin(w, r) {
		return false
	}

	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, musicBadType)
		return false
	}

	r.Body = http.MaxBytesReader(w, r.Body, musicMaxBodyBytes)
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
	if decoder.More() {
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
// that is not a plain http(s) address is dropped.
func (h *MusicHandler) safeArtwork(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" || len(value) > musicMaxArtworkLen || strings.ContainsAny(value, " \t\r\n") {
		return ""
	}
	// A root-relative path is Music Assistant's own artwork route. A
	// protocol-relative one would inherit whatever scheme the page happens to
	// use, so it is refused rather than guessed at.
	if strings.HasPrefix(value, "/") && !strings.HasPrefix(value, "//") && h.client != nil {
		value = h.client.Origin() + value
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

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}
