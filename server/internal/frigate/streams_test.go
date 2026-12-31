package frigate

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// buildStreamMembership fixtures: the allowlist for each camera is
// [camera key, valid registered live.streams values in sorted label order,
// registered <camera>_sub] with cross-camera claims removed.

func TestBuildStreamMembershipCandidates(t *testing.T) {
	tests := []struct {
		name string
		json string
		want map[string][]string
		ok   bool
	}{
		{
			name: "primary live aliases sorted deduped and registered sub",
			json: `{
				"cameras": {
					"boys": {"live": {"streams": {
						"high": "rtsp://user:pass@host/feed",
						"sub": "boys_sub",
						"zeta": "boys_zeta",
						"alpha": "boys_alpha"
					}}},
					"plain": {}
				},
				"go2rtc": {"streams": {"boys": "u", "boys_sub": "u", "boys_zeta": "u", "boys_alpha": "u", "plain": "u"}}
			}`,
			want: map[string][]string{
				"boys":  {"boys", "boys_alpha", "boys_sub", "boys_zeta"},
				"plain": {"plain"},
			},
			ok: true,
		},
		{
			name: "unregistered live values and non-identifier values are skipped",
			json: `{
				"cameras": {"boys": {"live": {"streams": {
					"a": "rtsp://x",
					"b": "weird name",
					"c": "unregistered_name",
					"d": 42,
					"e": {"nested": true},
					"f": "boys_ok"
				}}}},
				"go2rtc": {"streams": {"boys": "u", "boys_ok": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys", "boys_ok"}},
			ok:   true,
		},
		{
			name: "conventional sub only when registered",
			json: `{
				"cameras": {"boys": {}, "girls": {}},
				"go2rtc": {"streams": {"boys": "u", "boys_sub": "u", "girls": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys", "boys_sub"}, "girls": {"girls"}},
			ok:   true,
		},
		{
			name: "missing go2rtc section leaves primary only",
			json: `{"cameras": {"boys": {"live": {"streams": {"sub": "boys_sub"}}}}}`,
			want: map[string][]string{"boys": {"boys"}},
			ok:   true,
		},
		{
			name: "live value equal to own camera key dedupes to primary",
			json: `{
				"cameras": {"boys": {"live": {"streams": {"a": "boys"}}}},
				"go2rtc": {"streams": {"boys": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}},
			ok:   true,
		},
		{
			name: "another camera key as live value is rejected",
			json: `{
				"cameras": {
					"boys": {"live": {"streams": {"a": "girls"}}},
					"girls": {}
				},
				"go2rtc": {"streams": {"boys": "u", "girls": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}, "girls": {"girls"}},
			ok:   true,
		},
		{
			name: "another camera's registered sub is reserved to its base camera",
			json: `{
				"cameras": {
					"boys": {"live": {"streams": {"a": "girls_sub"}}},
					"girls": {"live": {"streams": {"a": "girls_sub"}}}
				},
				"go2rtc": {"streams": {"boys": "u", "girls": "u", "girls_sub": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}, "girls": {"girls", "girls_sub"}},
			ok:   true,
		},
		{
			name: "alias claimed by two cameras is ambiguous and excluded for both",
			json: `{
				"cameras": {
					"boys": {"live": {"streams": {"a": "shared_alias"}}},
					"girls": {"live": {"streams": {"a": "shared_alias"}}}
				},
				"go2rtc": {"streams": {"boys": "u", "girls": "u", "shared_alias": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}, "girls": {"girls"}},
			ok:   true,
		},
		{
			name: "registered sub of an unknown base is not claimed by anyone",
			json: `{
				"cameras": {
					"boys": {"live": {"streams": {"a": "orphan_sub"}}},
					"girls": {}
				},
				"go2rtc": {"streams": {"boys": "u", "girls": "u", "orphan_sub": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}, "girls": {"girls"}},
			ok:   true,
		},
		{
			name: "a real camera key ending in _sub is not added as its base camera's sub",
			json: `{
				"cameras": {"boys": {}, "boys_sub": {}},
				"go2rtc": {"streams": {"boys": "u", "boys_sub": "u"}}
			}`,
			want: map[string][]string{"boys": {"boys"}, "boys_sub": {"boys_sub"}},
			ok:   true,
		},
		{
			name: "case sensitive exact identifiers only",
			json: `{
				"cameras": {"boys": {"live": {"streams": {
					"a": "Boys_Sub",
					"b": "boys_sub ",
					"c": "boys-sub",
					"d": "boys_sub"
				}}}},
				"go2rtc": {"streams": {"boys": "u", "boys_sub": "u", "boys-sub": "u", "Boys_Sub": "u", "boys_sub ": "u"}}
			}`,
			// "Boys_Sub" is registered, a valid identifier and claimed only by
			// boys: an ordinary alias (the _sub reservation is case-sensitive).
			// "boys_sub " has a space: invalid identifier. "boys-sub" is a valid
			// identifier, registered, ordinary alias claimed only by boys.
			want: map[string][]string{"boys": {"boys", "Boys_Sub", "boys-sub", "boys_sub"}},
			ok:   true,
		},
		{
			name: "empty cameras object is authoritative with no members",
			json: `{"cameras": {}, "go2rtc": {"streams": {"x": "u"}}}`,
			want: map[string][]string{},
			ok:   true,
		},
		{
			name: "missing cameras is not authoritative",
			json: `{"go2rtc": {"streams": {"boys": "u"}}}`,
			want: nil,
			ok:   false,
		},
		{
			name: "null cameras is not authoritative",
			json: `{"cameras": null}`,
			want: nil,
			ok:   false,
		},
		{
			name: "malformed cameras is not authoritative",
			json: `{"cameras": 5}`,
			want: nil,
			ok:   false,
		},
		{
			name: "malformed optional sections leave cameras with primary only",
			json: `{
				"cameras": {"boys": {"live": {"streams": "not-an-object"}}, "girls": {"live": 7}},
				"go2rtc": {"streams": [1,2,3]}
			}`,
			want: map[string][]string{"boys": {"boys"}, "girls": {"girls"}},
			ok:   true,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			m, ok := buildStreamMembership([]byte(tc.json))
			if ok != tc.ok {
				t.Fatalf("authoritative = %v, want %v", ok, tc.ok)
			}
			if !tc.ok {
				return
			}
			got := map[string][]string{}
			for cam, srcs := range m.cameras {
				got[cam] = srcs
			}
			if len(got) != len(tc.want) {
				t.Fatalf("cameras = %v, want %v", got, tc.want)
			}
			for cam, wantSrcs := range tc.want {
				gotSrcs := got[cam]
				if len(gotSrcs) != len(wantSrcs) {
					t.Fatalf("%s sources = %v, want %v", cam, gotSrcs, wantSrcs)
				}
				for i := range wantSrcs {
					if gotSrcs[i] != wantSrcs[i] {
						t.Fatalf("%s sources = %v, want %v", cam, gotSrcs, wantSrcs)
					}
				}
			}
		})
	}
}

// testFrigate serves /api/config with controllable body, status and latency.
type testFrigate struct {
	mu       sync.Mutex
	config   string
	status   int
	delay    time.Duration
	requests int32
	unauth   bool
	srv      *httptest.Server
}

func newTestFrigate(t *testing.T, config string) *testFrigate {
	t.Helper()
	f := &testFrigate{config: config}
	f.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/config" {
			http.NotFound(w, r)
			return
		}
		atomic.AddInt32(&f.requests, 1)
		f.mu.Lock()
		status, delay, body, unauth := f.status, f.delay, f.config, f.unauth
		f.mu.Unlock()
		if delay > 0 {
			time.Sleep(delay)
		}
		if unauth {
			// never accept the session: forces doRequest refresh to fail
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		if status != 0 {
			http.Error(w, "upstream config failure with secret https://internal detail", status)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, body)
	}))
	t.Cleanup(f.srv.Close)
	return f
}

func (f *testFrigate) setConfig(config string, status int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.config, f.status = config, status
}

func (f *testFrigate) setDelay(d time.Duration) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.delay = d
}

func (f *testFrigate) requestCount() int {
	return int(atomic.LoadInt32(&f.requests))
}

const twoCameraConfig = `{
	"cameras": {
		"boys": {"live": {"streams": {"sub": "boys_sub"}}},
		"girls": {}
	},
	"go2rtc": {"streams": {"boys": "u", "boys_sub": "u", "girls": "u"}}
}`

func newResolvedClient(t *testing.T, f *testFrigate) *Client {
	t.Helper()
	c := NewClient(f.srv.URL)
	c.Configure(f.srv.URL, "admin", "hunter2", "")
	return c
}

func TestResolveStreamSelection(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)

	tests := []struct {
		name    string
		camera  string
		src     string
		want    string
		wantErr error
	}{
		{"omission selects camera key", "boys", "", "boys", nil},
		{"explicit primary equals omission", "boys", "boys", "boys", nil},
		{"validated alternate", "boys", "boys_sub", "boys_sub", nil},
		{"unknown camera", "nobody", "", "", ErrUnknownCamera},
		{"unknown camera with alternate", "nobody", "boys_sub", "", ErrUnknownCamera},
		{"unrelated source name", "boys", "orphan", "", ErrSourceNotAllowed},
		{"other camera key", "boys", "girls", "", ErrSourceNotAllowed},
		{"other camera sub", "boys", "girls_sub", "", ErrSourceNotAllowed},
		{"camera without alternate", "girls", "girls_sub", "", ErrSourceNotAllowed},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			route, err := c.ResolveStream(context.Background(), tc.camera, tc.src)
			if tc.wantErr != nil {
				if !errors.Is(err, tc.wantErr) {
					t.Fatalf("err = %v, want %v", err, tc.wantErr)
				}
				if route != nil {
					t.Fatalf("route returned with error: %+v", route)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if route.Source != tc.want {
				t.Fatalf("source = %q, want %q", route.Source, tc.want)
			}
		})
	}
}

func TestResolveStreamNotConfigured(t *testing.T) {
	c := NewClient("")
	if _, err := c.ResolveStream(context.Background(), "boys", ""); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("err = %v, want ErrNotConfigured", err)
	}
}

func TestResolveStreamColdConfigUnavailableFailsClosed(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	f.setConfig("", http.StatusServiceUnavailable)
	c := newResolvedClient(t, f)
	_, err := c.ResolveStream(context.Background(), "boys", "")
	if !errors.Is(err, ErrConfigUnavailable) {
		t.Fatalf("err = %v, want ErrConfigUnavailable", err)
	}
	if strings.Contains(err.Error(), f.srv.URL) || strings.Contains(err.Error(), "hunter2") {
		t.Fatalf("error leaks upstream details: %v", err)
	}
}

func TestResolveStreamWarmMembershipSurvivesConfigOutage(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)
	if _, err := c.ResolveStream(context.Background(), "boys", ""); err != nil {
		t.Fatalf("warm-up resolve: %v", err)
	}
	f.setConfig("", http.StatusServiceUnavailable)
	before := f.requestCount()
	route, err := c.ResolveStream(context.Background(), "boys", "")
	if err != nil {
		t.Fatalf("warm no-query resolve during outage: %v", err)
	}
	if route.Source != "boys" {
		t.Fatalf("source = %q, want boys", route.Source)
	}
	if after := f.requestCount(); after != before {
		t.Fatalf("warm resolve fetched config again: %d -> %d requests", before, after)
	}
	// A validated alternate is also allowed while the cache is still fresh.
	if _, err := c.ResolveStream(context.Background(), "boys", "boys_sub"); err != nil {
		t.Fatalf("warm alternate resolve during outage: %v", err)
	}
}

func TestResolveStreamExpiredRefreshFailureNeverUsesStaleAllowlist(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)
	c.SetStreamMembershipTTL(10 * time.Millisecond)
	if _, err := c.ResolveStream(context.Background(), "boys", "boys_sub"); err != nil {
		t.Fatalf("warm-up resolve: %v", err)
	}
	f.setConfig("", http.StatusServiceUnavailable)
	time.Sleep(20 * time.Millisecond)
	if _, err := c.ResolveStream(context.Background(), "boys", "boys_sub"); !errors.Is(err, ErrConfigUnavailable) {
		t.Fatalf("expired alternate resolve: err = %v, want ErrConfigUnavailable", err)
	}
}

func TestResolveStreamEmptyMembershipReplacesCacheButMalformedDoesNot(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)
	c.SetStreamMembershipTTL(10 * time.Millisecond)
	if _, err := c.ResolveStream(context.Background(), "boys", ""); err != nil {
		t.Fatalf("warm-up resolve: %v", err)
	}
	time.Sleep(20 * time.Millisecond)
	f.setConfig(`{"cameras": {}}`, 0)
	if _, err := c.ResolveStream(context.Background(), "boys", ""); !errors.Is(err, ErrUnknownCamera) {
		t.Fatalf("after valid empty membership: err = %v, want ErrUnknownCamera", err)
	}

	// Re-warm, then a malformed membership refresh must fail closed rather
	// than resurrect the stale allowlist.
	f.setConfig(twoCameraConfig, 0)
	if _, err := c.ListCameras(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ResolveStream(context.Background(), "boys", ""); err != nil {
		t.Fatalf("re-warm resolve: %v", err)
	}
	time.Sleep(20 * time.Millisecond)
	f.setConfig(`{"cameras": null}`, 0)
	if _, err := c.ResolveStream(context.Background(), "boys", ""); !errors.Is(err, ErrConfigUnavailable) {
		t.Fatalf("malformed membership refresh: err = %v, want ErrConfigUnavailable", err)
	}
}

func TestResolveStreamCoalescesColdRefresh(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	f.setDelay(50 * time.Millisecond)
	c := newResolvedClient(t, f)
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = c.ResolveStream(context.Background(), "boys", "")
		}()
	}
	wg.Wait()
	for i, err := range errs {
		if err != nil {
			t.Fatalf("concurrent resolve %d: %v", i, err)
		}
	}
	if n := f.requestCount(); n != 1 {
		t.Fatalf("cold refreshes = %d, want 1 (coalesced)", n)
	}
}

// Configure must swap generations: a route resolved against the old upstream
// (even while its config read is blocked) must stay bound to that upstream.
func TestResolveStreamPinsGenerationAcrossReconfigure(t *testing.T) {
	a := newTestFrigate(t, twoCameraConfig)
	a.setDelay(100 * time.Millisecond)
	b := newTestFrigate(t, twoCameraConfig)

	c := newResolvedClient(t, a)
	route, err := c.ResolveStream(context.Background(), "boys", "")
	if err != nil {
		t.Fatalf("warm-up resolve: %v", err)
	}
	_ = route

	c.SetStreamMembershipTTL(1 * time.Millisecond)
	time.Sleep(2 * time.Millisecond)

	done := make(chan *StreamRoute, 1)
	go func() {
		r, _ := c.ResolveStream(context.Background(), "boys", "")
		done <- r
	}()
	deadline := time.Now().Add(time.Second)
	for a.requestCount() < 2 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if a.requestCount() < 2 {
		t.Fatal("first upstream never received the pending validation")
	}
	c.Configure(b.srv.URL, "admin", "hunter2", "")
	got := <-done
	if got == nil {
		t.Fatal("resolve against blocked first upstream returned no route")
	}
	if !strings.Contains(got.WSBase, strings.TrimPrefix(a.srv.URL, "http://")) {
		t.Fatalf("route pinned to wrong upstream: %s (A=%s B=%s)", got.WSBase, a.srv.URL, b.srv.URL)
	}
	if b.requestCount() != 0 {
		t.Fatalf("validation from old generation dialed new upstream: %d requests", b.requestCount())
	}
}

func TestListCamerasExposesOrderedStreamSources(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)
	cameras, err := c.ListCameras(context.Background())
	if err != nil {
		t.Fatalf("list cameras: %v", err)
	}
	if len(cameras) != 2 {
		t.Fatalf("got %d cameras, want 2", len(cameras))
	}
	// deterministic order by name
	if cameras[0].Name != "boys" || cameras[1].Name != "girls" {
		t.Fatalf("camera order = %v, want [boys girls]", cameras)
	}
	if got := cameras[0].StreamSources; len(got) != 2 || got[0] != "boys" || got[1] != "boys_sub" {
		t.Fatalf("boys streamSources = %v, want [boys boys_sub]", got)
	}
	if got := cameras[1].StreamSources; len(got) != 1 || got[0] != "girls" {
		t.Fatalf("girls streamSources = %v, want [girls]", got)
	}
	if cameras[0].SnapshotURL != "/api/cameras/boys/snapshot" || cameras[0].StreamURL != "/api/cameras/boys/stream" {
		t.Fatalf("legacy fields changed: %+v", cameras[0])
	}

	// serialized JSON must carry streamSources and no upstream details
	data, err := json.Marshal(cameras)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), `"streamSources":["boys","boys_sub"]`) {
		t.Fatalf("json = %s", data)
	}
	if strings.Contains(string(data), f.srv.URL) {
		t.Fatalf("json leaks upstream base: %s", data)
	}
}

// A successful camera list must also warm the proxy membership cache.
func TestListCamerasWarmsStreamMembershipCache(t *testing.T) {
	f := newTestFrigate(t, twoCameraConfig)
	c := newResolvedClient(t, f)
	if _, err := c.ListCameras(context.Background()); err != nil {
		t.Fatalf("list cameras: %v", err)
	}
	before := f.requestCount()
	if _, err := c.ResolveStream(context.Background(), "boys", "boys_sub"); err != nil {
		t.Fatalf("resolve after list: %v", err)
	}
	if after := f.requestCount(); after != before {
		t.Fatalf("resolve refetched config: %d -> %d", before, after)
	}
}
