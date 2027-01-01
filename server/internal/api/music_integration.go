package api

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

// musicTokenMask replaces a stored access key in every response, and is the
// sentinel the Settings page echoes back to mean "leave the stored key alone".
// It matches the mask the rest of the settings surfaces use.
const musicTokenMask = "********"

// MusicIntegrationHandler is the Settings > Integrations > Music surface: the
// per-family CRUD the logged-in member drives, and the connection test that
// discovers speakers for the checkbox list. It is mounted behind settings.edit
// and separate from the playback routes, which a read-only kiosk also uses.
//
// Everything here is scoped to the caller's own family: whoever is signed in
// adds and edits music for their own household, and one family can never read
// or touch another family's server by guessing ids.
type MusicIntegrationHandler struct {
	svc *service.MusicService
}

func NewMusicIntegrationHandler(svc *service.MusicService) *MusicIntegrationHandler {
	return &MusicIntegrationHandler{svc: svc}
}

// familyID resolves the household the signed-in member belongs to. A session
// with no family (a bare device token) has no music to configure.
func (h *MusicIntegrationHandler) familyID(w http.ResponseWriter, r *http.Request) (string, bool) {
	user := auth.UserFromContext(r.Context())
	if user == nil || user.FamilyID == "" {
		writeError(w, http.StatusForbidden, "music settings are not available for this session")
		return "", false
	}
	return user.FamilyID, true
}

// maskMusicServer hides the access key before a server travels to the browser.
func maskMusicServer(server *service.MusicServer) {
	if server.Token != "" {
		server.Token = musicTokenMask
	}
}

// musicServerReq is the create/update body. Enabled is a pointer so "leave the
// switch alone" (absent) is distinguishable from "turn it off" (false).
type musicServerReq struct {
	Name    string `json:"name"`
	URL     string `json:"url"`
	Token   string `json:"token"`
	Enabled *bool  `json:"enabled"`
}

func (h *MusicIntegrationHandler) ListServers(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	servers, err := h.svc.ListServers(familyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load music settings")
		return
	}
	for i := range servers {
		maskMusicServer(&servers[i])
	}
	writeJSON(w, http.StatusOK, servers)
}

func (h *MusicIntegrationHandler) CreateServer(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	var req musicServerReq
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "url is required")
		return
	}

	server, err := h.svc.CreateServer(familyID, req.Name, req.URL, req.Token)
	if err != nil {
		// The only expected failure is URL validation, which is the caller's
		// to fix; anything else is reported generically.
		writeError(w, http.StatusBadRequest, musicConfigMessage(err))
		return
	}
	maskMusicServer(server)
	writeJSON(w, http.StatusCreated, server)
}

func (h *MusicIntegrationHandler) UpdateServer(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")

	var req musicServerReq
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.URL != "" && strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "url cannot be blank")
		return
	}

	// The browser echoes the mask back when the key was not edited; treat that
	// as "keep the stored token" rather than overwriting it with the mask.
	token := req.Token
	if token == musicTokenMask {
		token = ""
	}

	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	server, err := h.svc.UpdateServer(id, familyID, req.Name, req.URL, token, req.Enabled != nil, enabled)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "music server not found")
			return
		}
		writeError(w, http.StatusBadRequest, musicConfigMessage(err))
		return
	}
	maskMusicServer(server)
	writeJSON(w, http.StatusOK, server)
}

func (h *MusicIntegrationHandler) DeleteServer(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	if err := h.svc.DeleteServer(chi.URLParam(r, "id"), familyID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "music server not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "could not remove music server")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// musicTestResult is what a connection test answers with: whether it worked, a
// human-readable line, and the speakers to render as checkboxes. The upstream's
// own error text never travels to the browser.
type musicTestResult struct {
	OK      bool                       `json:"ok"`
	Message string                     `json:"message"`
	Players []service.DiscoveredPlayer `json:"players"`
}

// TestConfig checks a not-yet-saved URL/token pair, so the guided add flow can
// show the player list before anything is stored.
func (h *MusicIntegrationHandler) TestConfig(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.familyID(w, r); !ok {
		return
	}
	var req struct {
		URL   string `json:"url"`
		Token string `json:"token"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	players, err := h.svc.TestConfig(r.Context(), req.URL, req.Token)
	writeJSON(w, http.StatusOK, musicTestResultOf(players, err))
}

// TestServer runs the same discovery against a stored server.
func (h *MusicIntegrationHandler) TestServer(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	players, err := h.svc.TestServer(r.Context(), chi.URLParam(r, "id"), familyID)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "music server not found")
		return
	}
	writeJSON(w, http.StatusOK, musicTestResultOf(players, err))
}

// musicTestResultOf folds a discovery outcome into the browser-facing shape.
func musicTestResultOf(players []service.DiscoveredPlayer, err error) musicTestResult {
	if err != nil {
		return musicTestResult{OK: false, Message: musicTestMessage(err), Players: []service.DiscoveredPlayer{}}
	}
	if len(players) == 0 {
		return musicTestResult{OK: true, Message: "connected, but no players were found", Players: []service.DiscoveredPlayer{}}
	}
	return musicTestResult{
		OK:      true,
		Message: fmt.Sprintf("found %d player%s", len(players), plural(len(players))),
		Players: players,
	}
}

// musicTestMessage turns a discovery error into one safe, friendly line. The
// upstream error text (command names, HTTP internals) is never shown; only the
// shape of the failure is used to pick the wording. Each line names something
// the user can act on, because the form cannot show anything else.
func musicTestMessage(err error) string {
	msg := err.Error()
	switch {
	case strings.Contains(msg, "HTTP 401") || strings.Contains(msg, "HTTP 403"):
		return "the access key was rejected"
	case strings.Contains(msg, "token is required"):
		return "an access key is required"
	case strings.Contains(msg, "URL"):
		return "the server address is not valid"
	case strings.Contains(msg, "HTTP 404"):
		return "the server has no API at that address"
	case strings.Contains(msg, "HTTP 400"):
		return "the server is not answering like Music Assistant"
	case strings.Contains(msg, "HTTP 5"):
		return "the server reported an error"
	case strings.Contains(msg, "decode"):
		return "the server answered, but Horizon could not read it"
	default:
		return "could not reach the music server"
	}
}

// musicConfigMessage turns a create/update error into one safe line. URL
// validation is the common case and is reported as such.
func musicConfigMessage(err error) string {
	if strings.Contains(err.Error(), "URL") {
		return "the server address is not valid"
	}
	if errors.Is(err, service.ErrKeyNeeded) {
		return err.Error()
	}
	return "could not save the music server"
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

// SetPlayers stores the speakers the family ticked after a test. The list is
// sent whole and replaces whatever was allowed before, so unticking a speaker
// actually removes it.
func (h *MusicIntegrationHandler) SetPlayers(w http.ResponseWriter, r *http.Request) {
	familyID, ok := h.familyID(w, r)
	if !ok {
		return
	}
	id := chi.URLParam(r, "id")

	var req struct {
		Players []struct {
			PlayerID  string `json:"playerId"`
			Name      string `json:"name"`
			IsDefault bool   `json:"isDefault"`
		} `json:"players"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	players := make([]service.MusicPlayer, 0, len(req.Players))
	for _, p := range req.Players {
		players = append(players, service.MusicPlayer{PlayerID: p.PlayerID, Name: p.Name, IsDefault: p.IsDefault})
	}
	if err := h.svc.SetPlayers(id, familyID, players); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "music server not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "could not save players")
		return
	}

	// Echo the saved server back (masked) so the page can refresh its row
	// without a second round trip.
	server, err := h.svc.GetServer(id, familyID)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	maskMusicServer(server)
	writeJSON(w, http.StatusOK, server)
}
