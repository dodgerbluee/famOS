package api

import (
	"database/sql"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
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
	r.With(auth.RequirePermission("settings.edit")).Put("/playlists/{id}", h.PutPlaylist)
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
