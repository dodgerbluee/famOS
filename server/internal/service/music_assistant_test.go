package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/config"
)

const maTestToken = "ma-test-token-9b1c"

// maCapturedCall is what the fake Music Assistant server saw on the wire.
type maCapturedCall struct {
	method      string
	path        string
	query       string
	auth        string
	contentType string
	accept      string
	payload     map[string]any
}

// maFakeServer stands in for a Music Assistant instance during tests.
type maFakeServer struct {
	t      *testing.T
	ts     *httptest.Server
	mu     sync.Mutex
	calls  []maCapturedCall
	onCall func(w http.ResponseWriter, r *http.Request, call maCapturedCall)
}

func newMAFakeServer(t *testing.T, respond http.HandlerFunc) *maFakeServer {
	t.Helper()

	fake := &maFakeServer{t: t}
	fake.ts = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("music assistant sent a body that is not a JSON object: %v", err)
		}

		call := maCapturedCall{
			method:      r.Method,
			path:        r.URL.Path,
			query:       r.URL.RawQuery,
			auth:        r.Header.Get("Authorization"),
			contentType: r.Header.Get("Content-Type"),
			accept:      r.Header.Get("Accept"),
			payload:     payload,
		}

		fake.mu.Lock()
		fake.calls = append(fake.calls, call)
		fake.mu.Unlock()

		if respond != nil {
			respond(w, r)
		}
	}))
	t.Cleanup(fake.ts.Close)

	return fake
}

// client builds the client under test against the fake server.
func (f *maFakeServer) client(t *testing.T) *MusicAssistantClient {
	t.Helper()

	client, err := NewMusicAssistantClient(f.ts.URL, maTestToken)
	if err != nil {
		t.Fatalf("NewMusicAssistantClient(%q) returned error: %v", f.ts.URL, err)
	}
	return client
}

func (f *maFakeServer) recorded(t *testing.T) []maCapturedCall {
	t.Helper()

	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]maCapturedCall(nil), f.calls...)
}

// maRespondJSON replies to a command with a raw JSON value, the way POST /api
// does on success.
func maRespondJSON(body string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, body)
	}
}

func TestNewMusicAssistantClientValidatesOrigin(t *testing.T) {
	valid := []struct {
		in   string
		want string
	}{
		{"http://localhost:8095", "http://localhost:8095"},
		{"  http://localhost:8095/  ", "http://localhost:8095"},
		{"https://ma.example.com", "https://ma.example.com"},
		{"https://ma.example.com:8443/", "https://ma.example.com:8443"},
		{"http://192.168.4.21:8095", "http://192.168.4.21:8095"},
	}
	for _, tc := range valid {
		client, err := NewMusicAssistantClient(tc.in, maTestToken)
		if err != nil {
			t.Errorf("NewMusicAssistantClient(%q) returned error: %v", tc.in, err)
			continue
		}
		if client.Origin() != tc.want {
			t.Errorf("NewMusicAssistantClient(%q) origin = %q, want %q", tc.in, client.Origin(), tc.want)
		}
	}

	invalid := []string{
		"",
		"   ",
		"ma.example.com",
		"ma.example.com:8095",
		"ftp://ma.example.com:8095",
		"ws://ma.example.com:8095",
		"http://",
		"https://",
		"http://ma.example.com/music",
		"http://ma.example.com:8095/api",
		"http://ma.example.com:8095?token=abc",
		"http://ma.example.com:8095#top",
		"http://home:pass@ma.example.com:8095",
		"http://ma local:8095",
		"//ma.example.com",
		"http://ma.example.com:8095\nX-Injected: yes",
	}
	for _, in := range invalid {
		client, err := NewMusicAssistantClient(in, maTestToken)
		if err == nil {
			t.Errorf("NewMusicAssistantClient(%q) accepted origin %q", in, client.Origin())
			continue
		}
		if client != nil {
			t.Errorf("NewMusicAssistantClient(%q) returned a client alongside error %v", in, err)
		}
	}
}

func TestNewMusicAssistantClientRequiresToken(t *testing.T) {
	for _, token := range []string{"", "   ", "\t"} {
		if _, err := NewMusicAssistantClient("http://localhost:8095", token); err == nil {
			t.Errorf("NewMusicAssistantClient accepted empty token %q", token)
		}
	}

	client, err := NewMusicAssistantClient("http://localhost:8095", "  "+maTestToken+" ")
	if err != nil {
		t.Fatalf("NewMusicAssistantClient returned error: %v", err)
	}
	if got := client.token; got != maTestToken {
		t.Errorf("token = %q, want it trimmed to %q", got, maTestToken)
	}
}

func TestMusicAssistantCallRequestContract(t *testing.T) {
	fake := newMAFakeServer(t, maRespondJSON(`{"ok":true}`))
	client := fake.client(t)

	args := map[string]any{
		"player_id": "kitchen-speaker",
		"volume":    11,
		"shuffle":   true,
	}

	var out map[string]any
	if err := client.Call(context.Background(), "music.search_library", args, &out); err != nil {
		t.Fatalf("Call returned error: %v", err)
	}
	if !reflect.DeepEqual(out, map[string]any{"ok": true}) {
		t.Errorf("decoded %v, want {ok:true}", out)
	}

	calls := fake.recorded(t)
	if len(calls) != 1 {
		t.Fatalf("server saw %d requests, want 1", len(calls))
	}
	got := calls[0]

	if got.method != http.MethodPost {
		t.Errorf("method = %q, want POST", got.method)
	}
	if got.path != "/api" {
		t.Errorf("path = %q, want /api", got.path)
	}
	if got.query != "" {
		t.Errorf("query = %q, want none", got.query)
	}
	if got.auth != "Bearer "+maTestToken {
		t.Errorf("authorization = %q, want %q", got.auth, "Bearer "+maTestToken)
	}
	if got.contentType != "application/json" {
		t.Errorf("content-type = %q, want application/json", got.contentType)
	}
	if got.accept != "application/json" {
		t.Errorf("accept = %q, want application/json", got.accept)
	}

	if got.payload["command"] != "music.search_library" {
		t.Errorf("command = %v, want music.search_library", got.payload["command"])
	}

	messageID, ok := got.payload["message_id"].(string)
	if !ok || messageID == "" {
		t.Fatalf("message_id = %v, want a non-empty string", got.payload["message_id"])
	}
	if _, err := uuid.Parse(messageID); err != nil {
		t.Errorf("message_id %q is not a UUID: %v", messageID, err)
	}

	wantArgs := map[string]any{"player_id": "kitchen-speaker", "volume": float64(11), "shuffle": true}
	if !reflect.DeepEqual(got.payload["args"], wantArgs) {
		t.Errorf("args = %v, want %v", got.payload["args"], wantArgs)
	}

	// A second command must carry its own message id.
	if err := client.Call(context.Background(), "music.search_library", args, &out); err != nil {
		t.Fatalf("second Call returned error: %v", err)
	}
	calls = fake.recorded(t)
	if len(calls) != 2 {
		t.Fatalf("server saw %d requests, want 2", len(calls))
	}
	second, ok := calls[1].payload["message_id"].(string)
	if !ok {
		t.Fatalf("second message_id = %v, want a string", calls[1].payload["message_id"])
	}
	if second == messageID {
		t.Errorf("message_id %q was reused across commands", messageID)
	}
}

func TestMusicAssistantCallNilArgsSendsEmptyObject(t *testing.T) {
	fake := newMAFakeServer(t, maRespondJSON(`null`))
	client := fake.client(t)

	if err := client.Call(context.Background(), "player.power_off", nil, nil); err != nil {
		t.Fatalf("Call returned error: %v", err)
	}

	calls := fake.recorded(t)
	if len(calls) != 1 {
		t.Fatalf("server saw %d requests, want 1", len(calls))
	}
	args, ok := calls[0].payload["args"]
	if !ok {
		t.Fatalf("body %v has no args field", calls[0].payload)
	}
	if !reflect.DeepEqual(args, map[string]any{}) {
		t.Errorf("args = %#v, want an empty object", args)
	}
}

// maPlayer and maPlayers mirror the shapes Music Assistant returns for player
// commands.
type maPlayer struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Power   *bool  `json:"power"`
	Volume  int    `json:"volume"`
	Playing bool   `json:"playing"`
}

type maPlayers struct {
	Players []maPlayer `json:"players"`
}

func TestMusicAssistantCallDecodesRawResponses(t *testing.T) {
	on, off := true, false

	cases := []struct {
		name string
		body string
		out  func() any
		want any
	}{
		{
			name: "string",
			body: `"kitchen-speaker"`,
			out:  func() any { var v string; return &v },
			want: "kitchen-speaker",
		},
		{
			name: "boolean",
			body: `true`,
			out:  func() any { var v bool; return &v },
			want: true,
		},
		{
			name: "number",
			body: `42`,
			out:  func() any { var v int; return &v },
			want: 42,
		},
		{
			name: "array of scalars",
			body: `["kitchen","bedroom","patio"]`,
			out:  func() any { var v []string; return &v },
			want: []string{"kitchen", "bedroom", "patio"},
		},
		{
			name: "array of objects",
			body: `[{"id":"1","name":"Kitchen","power":true,"volume":11,"playing":true},{"id":"2","name":"Patio","power":false}]`,
			out:  func() any { var v []maPlayer; return &v },
			want: []maPlayer{
				{ID: "1", Name: "Kitchen", Power: &on, Volume: 11, Playing: true},
				{ID: "2", Name: "Patio", Power: &off},
			},
		},
		{
			name: "object",
			body: `{"players":[{"id":"kitchen","name":"Kitchen"}]}`,
			out:  func() any { var v maPlayers; return &v },
			want: maPlayers{Players: []maPlayer{{ID: "kitchen", Name: "Kitchen"}}},
		},
		{
			name: "nested object",
			body: `{"player_id":"kitchen","settings":{"volume":11,"muted":false},"uri":null}`,
			out:  func() any { var v map[string]any; return &v },
			want: map[string]any{
				"player_id": "kitchen",
				"settings":  map[string]any{"volume": float64(11), "muted": false},
				"uri":       nil,
			},
		},
		{
			name: "null clears a slice",
			body: `null`,
			out:  func() any { v := []string{"stale"}; return &v },
			want: []string(nil),
		},
		{
			name: "null leaves a scalar untouched",
			body: `null`,
			out:  func() any { v := "stale"; return &v },
			want: "stale",
		},
		{
			name: "empty body leaves out untouched",
			body: ``,
			out:  func() any { v := map[string]any{"stale": true}; return &v },
			want: map[string]any{"stale": true},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake := newMAFakeServer(t, maRespondJSON(tc.body))
			client := fake.client(t)

			out := tc.out()
			if err := client.Call(context.Background(), "music.get_players", nil, out); err != nil {
				t.Fatalf("Call returned error: %v", err)
			}

			got := reflect.ValueOf(out).Elem().Interface()
			if !reflect.DeepEqual(got, tc.want) {
				t.Errorf("decoded %#v, want %#v", got, tc.want)
			}
		})
	}
}

func TestMusicAssistantCallIgnoresResultWithoutOut(t *testing.T) {
	entries := make([]map[string]any, 512)
	for i := range entries {
		entries[i] = map[string]any{
			"id":   fmt.Sprintf("track-%d", i),
			"name": strings.Repeat("A long library entry ", 8),
		}
	}
	payload, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}

	fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if _, err := w.Write(payload); err != nil {
			t.Errorf("writing the result: %v", err)
		}
	})
	client := fake.client(t)

	if err := client.Call(context.Background(), "music.play_media", map[string]any{"uri": "library://1"}, nil); err != nil {
		t.Fatalf("Call with nil out returned error: %v", err)
	}
	if calls := fake.recorded(t); len(calls) != 1 {
		t.Fatalf("server saw %d requests, want 1", len(calls))
	}
}

func TestMusicAssistantCallLargeLibraryResult(t *testing.T) {
	const tracks = 5000

	type track struct {
		URI    string `json:"uri"`
		Name   string `json:"name"`
		Artist string `json:"artist"`
		Dur    int    `json:"duration"`
	}

	library := make([]track, 0, tracks)
	for i := 0; i < tracks; i++ {
		library = append(library, track{
			URI:    fmt.Sprintf("library://track/%d", i),
			Name:   fmt.Sprintf("Track %d", i),
			Artist: fmt.Sprintf("Artist %d", i%37),
			Dur:    180 + i,
		})
	}
	payload, err := json.Marshal(library)
	if err != nil {
		t.Fatal(err)
	}

	fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		if _, err := w.Write(payload); err != nil {
			t.Errorf("writing the library: %v", err)
		}
	})
	client := fake.client(t)

	var got []track
	if err := client.Call(context.Background(), "music.library.search_tracks", map[string]any{"limit": tracks}, &got); err != nil {
		t.Fatalf("Call returned error: %v", err)
	}

	if len(got) != tracks {
		t.Fatalf("decoded %d tracks, want %d", len(got), tracks)
	}
	if !reflect.DeepEqual(got[0], library[0]) {
		t.Errorf("first track = %+v, want %+v", got[0], library[0])
	}
	if !reflect.DeepEqual(got[tracks-1], library[tracks-1]) {
		t.Errorf("last track = %+v, want %+v (body looks truncated)", got[tracks-1], library[tracks-1])
	}
}

func TestMusicAssistantCallNonSuccessStatus(t *testing.T) {
	// Upstream detail that must never reach a family screen or a log line the
	// handler echoes back.
	const upstreamDetail = "token sm-SECRET-4f7a rejected while reading /opt/music-assistant/tokens.json"

	for _, status := range []int{
		http.StatusBadRequest,
		http.StatusUnauthorized,
		http.StatusForbidden,
		http.StatusNotFound,
		http.StatusUnprocessableEntity,
		http.StatusInternalServerError,
		http.StatusBadGateway,
		http.StatusServiceUnavailable,
	} {
		t.Run(strconv.Itoa(status), func(t *testing.T) {
			fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(status)
				fmt.Fprintf(w, `{"error":%q}`, upstreamDetail)
			})
			client := fake.client(t)

			out := map[string]any{"stale": true}
			err := client.Call(context.Background(), "music.play_media", map[string]any{"uri": "library://1"}, &out)
			if err == nil {
				t.Fatalf("Call accepted HTTP %d", status)
			}
			if !strings.Contains(err.Error(), strconv.Itoa(status)) {
				t.Errorf("error %q does not mention status %d", err, status)
			}
			if strings.Contains(err.Error(), upstreamDetail) ||
				strings.Contains(err.Error(), "sm-SECRET-4f7a") ||
				strings.Contains(err.Error(), "/opt/music-assistant") {
				t.Errorf("error %q leaks the upstream body", err)
			}
			if strings.Contains(err.Error(), maTestToken) {
				t.Errorf("error %q leaks the bearer token", err)
			}
			if !reflect.DeepEqual(out, map[string]any{"stale": true}) {
				t.Errorf("out = %v, want it untouched after a rejected command", out)
			}
		})
	}
}

func TestMusicAssistantCallMalformedSuccessBody(t *testing.T) {
	fake := newMAFakeServer(t, maRespondJSON(`{"players": [`))
	client := fake.client(t)

	var out struct {
		Players []string `json:"players"`
	}
	err := client.Call(context.Background(), "music.get_players", nil, &out)
	if err == nil {
		t.Fatal("Call accepted a truncated JSON body")
	}
	if strings.Contains(err.Error(), maTestToken) {
		t.Errorf("error %q leaks the bearer token", err)
	}
}

func TestMusicAssistantCallOutages(t *testing.T) {
	t.Run("server down", func(t *testing.T) {
		fake := newMAFakeServer(t, maRespondJSON(`"kitchen"`))
		client := fake.client(t)
		fake.ts.Close()

		var out string
		err := client.Call(context.Background(), "music.get_players", nil, &out)
		if err == nil {
			t.Fatal("Call succeeded against a closed server")
		}
		if !strings.Contains(err.Error(), "music assistant unreachable") {
			t.Errorf("error %q should report the outage", err)
		}
		if strings.Contains(err.Error(), maTestToken) {
			t.Errorf("error %q leaks the bearer token", err)
		}
		if out != "" {
			t.Errorf("out = %q, want it untouched", out)
		}
	})

	t.Run("connection closed before responding", func(t *testing.T) {
		fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
			hijacker, ok := w.(http.Hijacker)
			if !ok {
				t.Error("test server cannot hijack the connection")
				return
			}
			conn, _, err := hijacker.Hijack()
			if err != nil {
				t.Errorf("hijack failed: %v", err)
				return
			}
			conn.Close()
		})
		client := fake.client(t)

		var out map[string]any
		if err := client.Call(context.Background(), "music.get_players", nil, &out); err == nil {
			t.Fatal("Call succeeded against a dropped connection")
		}
	})

	t.Run("deadline exceeded", func(t *testing.T) {
		fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
			<-r.Context().Done()
		})
		client := fake.client(t)

		ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
		defer cancel()

		var out string
		err := client.Call(ctx, "music.play_media", nil, &out)
		if err == nil {
			t.Fatal("Call succeeded past the deadline")
		}
		if !errors.Is(err, context.DeadlineExceeded) {
			t.Errorf("error %q does not wrap context.DeadlineExceeded", err)
		}
	})

	t.Run("already cancelled", func(t *testing.T) {
		var reached int32
		fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt32(&reached, 1)
			maRespondJSON(`"kitchen"`)(w, r)
		})
		client := fake.client(t)

		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		var out string
		if err := client.Call(ctx, "music.get_players", nil, &out); err == nil {
			t.Fatal("Call succeeded with a cancelled context")
		}
		if got := atomic.LoadInt32(&reached); got != 0 {
			t.Errorf("cancelled context still sent %d request(s)", got)
		}
	})
}

func TestMusicAssistantCallDoesNotFollowRedirects(t *testing.T) {
	var followed int32

	fake := newMAFakeServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api" {
			atomic.AddInt32(&followed, 1)
			maRespondJSON(`"redirected"`)(w, r)
			return
		}
		w.Header().Set("Location", "/api")
		w.WriteHeader(http.StatusFound)
	})
	client := fake.client(t)

	var out string
	err := client.Call(context.Background(), "music.get_players", nil, &out)
	if err == nil {
		t.Fatal("Call followed a redirect")
	}
	if !strings.Contains(err.Error(), strconv.Itoa(http.StatusFound)) {
		t.Errorf("error %q should report the redirect status", err)
	}
	if got := atomic.LoadInt32(&followed); got != 0 {
		t.Errorf("client followed the redirect %d time(s)", got)
	}
	if out != "" {
		t.Errorf("out = %q, want it untouched", out)
	}
}

func TestMusicAssistantCallRejectsBadInput(t *testing.T) {
	fake := newMAFakeServer(t, maRespondJSON(`null`))
	client := fake.client(t)

	for _, command := range []string{"", "   ", "\n"} {
		if err := client.Call(context.Background(), command, nil, nil); err == nil {
			t.Errorf("Call accepted command %q", command)
		}
	}
	if calls := fake.recorded(t); len(calls) != 0 {
		t.Errorf("blank commands still sent %d request(s)", len(calls))
	}

	var nilClient *MusicAssistantClient
	if err := nilClient.Call(context.Background(), "music.get_players", nil, nil); err == nil {
		t.Error("a nil client accepted a command")
	}
	if nilClient.Origin() != "" {
		t.Error("nil client reports an origin")
	}
}

func TestConfigLoadsMusicAssistantFields(t *testing.T) {
	t.Setenv("MUSIC_ASSISTANT_URL", "https://ma.home.lan:8095")
	t.Setenv("MUSIC_ASSISTANT_TOKEN", "ma-token")
	t.Setenv("MUSIC_ASSISTANT_FAMILY_ID", "family-1")
	t.Setenv("MUSIC_ASSISTANT_KIOSK_ID", "kiosk-kitchen")
	t.Setenv("MUSIC_ASSISTANT_PLAYER_ID", "player-living-room")
	t.Setenv("MUSIC_ASSISTANT_ALLOWED_PLAYERS", "player-living-room, player-kitchen ,,player-patio")
	t.Setenv("MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS", "true")

	cfg := config.Load()

	if cfg.MusicAssistantURL != "https://ma.home.lan:8095" {
		t.Errorf("MusicAssistantURL = %q", cfg.MusicAssistantURL)
	}
	if cfg.MusicAssistantToken != "ma-token" {
		t.Errorf("MusicAssistantToken = %q", cfg.MusicAssistantToken)
	}
	if cfg.MusicAssistantFamilyID != "family-1" {
		t.Errorf("MusicAssistantFamilyID = %q", cfg.MusicAssistantFamilyID)
	}
	if cfg.MusicAssistantKioskID != "kiosk-kitchen" {
		t.Errorf("MusicAssistantKioskID = %q", cfg.MusicAssistantKioskID)
	}
	if cfg.MusicAssistantPlayerID != "player-living-room" {
		t.Errorf("MusicAssistantPlayerID = %q", cfg.MusicAssistantPlayerID)
	}
	want := []string{"player-living-room", "player-kitchen", "player-patio"}
	if !reflect.DeepEqual(cfg.MusicAssistantAllowedPlayers, want) {
		t.Errorf("MusicAssistantAllowedPlayers = %#v, want %#v", cfg.MusicAssistantAllowedPlayers, want)
	}
	if !cfg.MusicAssistantAllowDevOrigins {
		t.Error("MusicAssistantAllowDevOrigins = false, want the configured true")
	}

	// The configured origin and token have to be usable by the client as is.
	if _, err := NewMusicAssistantClient(cfg.MusicAssistantURL, cfg.MusicAssistantToken); err != nil {
		t.Errorf("client rejected the configured URL and token: %v", err)
	}
}

func TestConfigMusicAssistantDefaults(t *testing.T) {
	t.Setenv("MUSIC_ASSISTANT_URL", "")
	t.Setenv("MUSIC_ASSISTANT_TOKEN", "")
	t.Setenv("MUSIC_ASSISTANT_ALLOWED_PLAYERS", "")
	t.Setenv("MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS", "")

	cfg := config.Load()

	if cfg.MusicAssistantURL == "" {
		t.Error("MusicAssistantURL should default to the local Music Assistant origin")
	}
	if _, err := NewMusicAssistantClient(cfg.MusicAssistantURL, "token"); err != nil {
		t.Errorf("default MusicAssistantURL %q is not a usable origin: %v", cfg.MusicAssistantURL, err)
	}
	if cfg.MusicAssistantToken != "" {
		t.Errorf("MusicAssistantToken = %q, want empty until configured", cfg.MusicAssistantToken)
	}
	if len(cfg.MusicAssistantAllowedPlayers) != 0 {
		t.Errorf("MusicAssistantAllowedPlayers = %#v, want none", cfg.MusicAssistantAllowedPlayers)
	}
	if cfg.MusicAssistantAllowDevOrigins {
		t.Error("MusicAssistantAllowDevOrigins should default to false so production never trusts the dev frontends")
	}
	if _, err := NewMusicAssistantClient(cfg.MusicAssistantURL, cfg.MusicAssistantToken); err == nil {
		t.Error("an unconfigured token should not build a client")
	}
}
