package api

import (
	"net/http"
	"strings"
	"testing"
)

func TestMusicPlaySendsLibraryMediaToTheAllowedQueue(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	rec := musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/2","player":"`+musicPlayerKitchen+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerKitchen,
		"media":    []any{"library://playlist/2"},
	}))

	var played musicCommandResponse
	musicDecode(t, rec, &played)
	if played.Status != "ok" || played.PlayerID != musicPlayerKitchen || played.URI != "library://playlist/2" {
		t.Errorf("play response = %+v, want the accepted player and uri", played)
	}
	musicWantNoLeak(t, rec)

	// With no player in the body the living-room speaker is implied.
	fixture.reset()
	rec = musicWrite(t, handler, "kitchen-kiosk", "/api/music/play", `{"uri":"library://artist/7"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play for an artist returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerLivingRoom,
		"media":    []any{"library://artist/7"},
	}))

	// An album is playable too, because the page lists albums and gives every
	// card a play button: a uri the listing hands out that /play refuses would
	// turn that button into an error message.
	fixture.reset()
	rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://album/1","player":"`+musicPlayerKitchen+`"}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST /play for an album returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerKitchen,
		"media":    []any{"library://album/1"},
	}))

	for _, tc := range []struct {
		name string
		body string
	}{
		{"remote stream", `{"uri":"https://stream.example.test/live.mp3"}`},
		{"remote lan stream", `{"uri":"http://10.0.0.5:8000/radio"}`},
		{"provider uri", `{"uri":"spotify://playlist/9"}`},
		{"track uri", `{"uri":"library://track/9"}`},
		{"query smuggled in", `{"uri":"library://playlist/1?queue_id=` + musicPlayerKitchen + `"}`},
		{"nested path", `{"uri":"library://playlist/1/2"}`},
		{"credentials", `{"uri":"library://playlist@evil.test/1"}`},
		{"missing uri", `{"player":"` + musicPlayerKitchen + `"}`},
		{"blank uri", `{"uri":"   "}`},
		{"client-named command", `{"uri":"library://playlist/1","command":"players/cmd/volume_set"}`},
		{"client-named queue", `{"uri":"library://playlist/1","queue_id":"` + musicPlayerKitchen + `"}`},
		{"malformed json", `{"uri":`},
		{"two values", `{"uri":"library://playlist/1"}{"uri":"library://playlist/2"}`},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/play", tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("POST /play with %s (%s) returned %d, want 400: %s", tc.name, tc.body, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}

	// A foreign speaker is refused even with a valid uri.
	fixture.reset()
	rec = musicWrite(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1","player":"player-garage"}`)
	if rec.Code != http.StatusForbidden {
		t.Errorf("POST /play for a foreign speaker returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)

	// Writes need a same-origin JSON body of a sane size.
	fixture.reset()
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "https://elsewhere.example.test", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin POST /play returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("origin-less POST /play returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, musicAppOrigin, "text/plain")
	if rec.Code != http.StatusUnsupportedMediaType {
		t.Errorf("POST /play as text/plain returned %d, want 415: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/`+strings.Repeat("a", 9000)+`"}`, musicAppOrigin, "application/json")
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Errorf("oversized POST /play returned %d, want 413: %s", rec.Code, rec.Body.String())
	}
	rec = musicSend(t, handler, "parent", "/api/music/play", `{"uri":"library://playlist/1"}`, "http://localhost:5173", "application/json")
	if rec.Code != http.StatusOK {
		t.Errorf("POST /play from the development frontend returned %d, want 200: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/play_media", map[string]any{
		"queue_id": musicPlayerLivingRoom,
		"media":    []any{"library://playlist/1"},
	}))
}

func TestMusicControlRunsOnlyTheBoundCommands(t *testing.T) {
	fixture, handler := setupMusicAPI(t)

	for _, tc := range []struct {
		action  string
		command string
	}{
		{"play", "player_queues/play"},
		{"pause", "player_queues/pause"},
		{"next", "player_queues/next"},
		{"previous", "player_queues/previous"},
		{"stop", "player_queues/stop"},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "kitchen-kiosk", "/api/music/control",
			`{"action":"`+tc.action+`","player":"`+musicPlayerKitchen+`"}`)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /control %s returned %d: %s", tc.action, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture, musicCall(tc.command, map[string]any{"queue_id": musicPlayerKitchen}))

		var response musicCommandResponse
		musicDecode(t, rec, &response)
		if response.Action != tc.action || response.PlayerID != musicPlayerKitchen {
			t.Errorf("control %s response = %+v, want the action and selected speaker", tc.action, response)
		}
		musicWantNoLeak(t, rec)
	}

	for _, volume := range []struct {
		body string
		want int
	}{
		{`{"volume":0}`, 0},
		// The low end is where a scale mistake hurts: 1 must reach Music
		// Assistant as 1, not as a fraction that clamps to a silent speaker.
		{`{"volume":1}`, 1},
		{`{"volume":100}`, 100},
		{`{"volume":37,"player":"` + musicPlayerKitchen + `"}`, 37},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/control", volume.body)
		if rec.Code != http.StatusOK {
			t.Fatalf("POST /control %s returned %d: %s", volume.body, rec.Code, rec.Body.String())
		}
		wantPlayer := musicPlayerLivingRoom
		if volume.want == 37 {
			wantPlayer = musicPlayerKitchen
		}
		// The browser sends a whole percent and players/cmd/volume_set expects
		// a whole percent, so the number is forwarded as it arrived.
		musicWantCommands(t, fixture, musicCall("players/cmd/volume_set", map[string]any{
			"player_id":    wantPlayer,
			"volume_level": float64(volume.want),
		}))

		var changed musicCommandResponse
		musicDecode(t, rec, &changed)
		if changed.Volume == nil || *changed.Volume != volume.want {
			t.Errorf("volume response = %+v, want the percent the browser sent", changed)
		}
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"volume above the range", `{"volume":101}`},
		{"volume below the range", `{"volume":-1}`},
		{"fractional volume", `{"volume":37.5}`},
		{"volume as text", `{"volume":"loud"}`},
		{"unbound action", `{"action":"seek"}`},
		{"power action", `{"action":"power_off"}`},
		{"command injection", `{"action":"players/cmd/volume_set"}`},
		{"action and volume", `{"action":"play","volume":10}`},
		{"neither", `{"player":"` + musicPlayerKitchen + `"}`},
		{"empty object", `{}`},
		{"client-named queue", `{"action":"play","queue_id":"` + musicPlayerKitchen + `"}`},
	} {
		fixture.reset()
		rec := musicWrite(t, handler, "parent", "/api/music/control", tc.body)
		if rec.Code != http.StatusBadRequest {
			t.Errorf("POST /control with %s (%s) returned %d, want 400: %s", tc.name, tc.body, rec.Code, rec.Body.String())
		}
		musicWantCommands(t, fixture)
	}

	fixture.reset()
	rec := musicWrite(t, handler, "parent", "/api/music/control", `{"action":"play","player":"player-garage"}`)
	if rec.Code != http.StatusForbidden {
		t.Errorf("POST /control for a foreign speaker returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)

	fixture.reset()
	rec = musicSend(t, handler, "parent", "/api/music/control", `{"action":"play"}`, "https://elsewhere.example.test", "application/json")
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-origin POST /control returned %d, want 403: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture)
}

// TestMusicVolumeScaleMatchesMusicAssistant pins the conversion in both
// directions. Music Assistant reports and accepts volume_level as a whole
// percent between 0 and 100 - the scale every FamOS surface already uses -
// while older builds answered with a float between 0.0 and 1.0. Nothing else
// in the handler knows which scale upstream uses, so if that convention ever
// moves, this is the test that says so.
func TestMusicVolumeScaleMatchesMusicAssistant(t *testing.T) {
	for _, tc := range []struct {
		raw  float64
		want int
	}{
		{0, 0},
		// A whole number is already a percent, including at the bottom of the
		// range: a speaker at 1 % must not read as one about to be multiplied
		// back up.
		{1, 1},
		{11, 11},
		{42, 42},
		{100, 100},
		// A value with a fraction in it can only be the old 0.0-1.0 scale, so
		// it is scaled up rather than rounded down to silence.
		{0.11, 11},
		{0.42, 42},
		{0.5, 50},
		{0.99, 99},
		// Out of range in either direction is clamped, never wrapped.
		{-0.2, 0},
		{130, 100},
	} {
		level := tc.raw
		player := maPlayer{PlayerID: musicPlayerLivingRoom, VolumeLevel: &level}
		got := player.volume()
		if got == nil {
			t.Errorf("volume_level %v read as no level at all, want %d percent", tc.raw, tc.want)
			continue
		}
		if *got != tc.want {
			t.Errorf("volume_level %v read as %d percent, want %d", tc.raw, *got, tc.want)
		}
	}

	// A missing level stays missing: an unknown speaker must not read as muted.
	if unknown := (maPlayer{PlayerID: musicPlayerLivingRoom}).volume(); unknown != nil {
		t.Errorf("volume_level absent read as %d, want no level at all", *unknown)
	}

	// The write side is the exact inverse of the read side, so a level the
	// browser sets is the level it reads back on the next poll - and the value
	// that goes upstream is a whole percent, never a fraction of one.
	for _, percent := range []int{0, 1, 11, 37, 42, 50, 100} {
		sent := float64(percent)
		if back := maVolumePercent(sent); back != percent {
			t.Errorf("volume %d goes upstream as %v, which reads back as %d", percent, sent, back)
		}
	}
}

func TestMusicSeekUsesActiveQueueAndChecksCurrentTrack(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	var now musicNowPlaying
	musicDecode(t, musicGet(t, handler, "parent", "/api/music/now-playing"), &now)
	if now.QueueItemID != "9" {
		t.Fatalf("queueItemId = %q, want current item 9", now.QueueItemID)
	}
	lookup := musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom})
	fixture.reset()
	if rec := musicWrite(t, handler, "parent", "/api/music/seek", `{"queueItemId":"9","position":102}`); rec.Code != http.StatusOK {
		t.Fatalf("seek status %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, lookup, musicCall("player_queues/seek", map[string]any{
		"queue_id": "queue-living-room", "position": float64(102),
	}))
	for _, tc := range []struct {
		body        string
		status      int
		checksQueue bool
	}{
		{`{"queueItemId":"8","position":102}`, http.StatusConflict, true},
		{`{"queueItemId":"9","position":215}`, http.StatusBadRequest, true},
		{`{"queueItemId":"9","position":-1}`, http.StatusBadRequest, false},
		{`{"queueItemId":"9"}`, http.StatusBadRequest, false},
		{`{"queueItemId":"9","position":0,"player":"other"}`, http.StatusForbidden, false},
	} {
		fixture.reset()
		if rec := musicWrite(t, handler, "parent", "/api/music/seek", tc.body); rec.Code != tc.status {
			t.Errorf("seek %s: status %d, want %d", tc.body, rec.Code, tc.status)
		}
		if tc.checksQueue {
			musicWantCommands(t, fixture, lookup)
		} else {
			musicWantCommands(t, fixture)
		}
	}
}

func TestMusicSeekDoesNotResumePausedQueue(t *testing.T) {
	fixture, handler := setupMusicAPI(t)
	fixture.mu.Lock()
	fixture.queueState = "paused"
	fixture.mu.Unlock()
	rec := musicWrite(t, handler, "parent", "/api/music/seek", `{"queueItemId":"9","position":102}`)
	if rec.Code != http.StatusConflict {
		t.Fatalf("seek on a paused queue returned %d: %s", rec.Code, rec.Body.String())
	}
	musicWantCommands(t, fixture, musicCall("player_queues/get_active_queue", map[string]any{"player_id": musicPlayerLivingRoom}))
}
