package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/service"
)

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
