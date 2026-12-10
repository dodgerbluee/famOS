package frigate

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

var (
	ErrNotConfigured     = errors.New("frigate not configured")
	ErrConfigUnavailable = errors.New("frigate camera configuration unavailable")
	ErrUnknownCamera     = errors.New("camera not found")
	ErrSourceNotAllowed  = errors.New("stream source not found for camera")
	streamIdentifier     = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

type streamMembership struct{ cameras map[string][]string }
type streamCache struct {
	mu      sync.Mutex
	value   streamMembership
	fetched time.Time
	pending *streamFetch
}
type streamFetch struct {
	done  chan struct{}
	value streamMembership
	err   error
}

type StreamRoute struct {
	Source string
	WSBase string
	Client *Client
}

func buildStreamMembership(data []byte) (streamMembership, bool) {
	var config struct {
		Cameras map[string]json.RawMessage `json:"cameras"`
		Go2RTC  json.RawMessage            `json:"go2rtc"`
	}
	if json.Unmarshal(data, &config) != nil || config.Cameras == nil {
		return streamMembership{}, false
	}
	var rtc struct {
		Streams map[string]json.RawMessage `json:"streams"`
	}
	if json.Unmarshal(config.Go2RTC, &rtc) != nil {
		rtc.Streams = nil
	}
	result := streamMembership{cameras: make(map[string][]string)}
	ordered := make(map[string][]string)
	owners := make(map[string]string)
	for camera := range config.Cameras {
		owners[camera] = camera
	}
	for camera := range config.Cameras {
		if _, taken := owners[camera+"_sub"]; !taken {
			owners[camera+"_sub"] = camera
		}
	}
	for camera, raw := range config.Cameras {
		if !streamIdentifier.MatchString(camera) {
			continue
		}
		result.cameras[camera] = []string{camera}
		var entry struct {
			Live struct {
				Streams map[string]json.RawMessage `json:"streams"`
			} `json:"live"`
		}
		if json.Unmarshal(raw, &entry) != nil {
			continue
		}
		labels := make([]string, 0, len(entry.Live.Streams))
		for label := range entry.Live.Streams {
			labels = append(labels, label)
		}
		sort.Strings(labels)
		for _, label := range labels {
			var name string
			if json.Unmarshal(entry.Live.Streams[label], &name) != nil || !streamIdentifier.MatchString(name) {
				continue
			}
			if _, registered := rtc.Streams[name]; !registered {
				continue
			}
			if owner, reserved := owners[name]; reserved && owner != camera {
				continue
			}
			if strings.HasSuffix(name, "_sub") {
				if _, known := owners[name]; !known {
					continue
				}
			}
			ordered[camera] = append(ordered[camera], name)
		}
	}
	counts := make(map[string]int)
	for _, list := range ordered {
		seen := make(map[string]bool)
		for _, name := range list {
			if !seen[name] {
				counts[name]++
				seen[name] = true
			}
		}
	}
	for camera, list := range result.cameras {
		for _, name := range ordered[camera] {
			if counts[name] == 1 && !slices.Contains(list, name) {
				list = append(list, name)
			}
		}
		sub := camera + "_sub"
		if _, exists := rtc.Streams[sub]; exists && owners[sub] == camera && !slices.Contains(list, sub) {
			list = append(list, sub)
		}
		result.cameras[camera] = list
	}
	return result, true
}

func (c *Client) SetStreamMembershipTTL(ttl time.Duration) {
	c.mu.Lock()
	c.streamTTL = ttl
	c.mu.Unlock()
}

// All callers use a pinned generation. Only successful refreshes replace membership.
func (c *Client) streamMembership(ctx context.Context, force bool) (streamMembership, error) {
	if c.baseURL == "" {
		return streamMembership{}, ErrNotConfigured
	}
	m := c.streams
	m.mu.Lock()
	if !force && !m.fetched.IsZero() && time.Since(m.fetched) < c.streamTTL {
		v := m.value
		m.mu.Unlock()
		return v, nil
	}
	if f := m.pending; f != nil {
		m.mu.Unlock()
		select {
		case <-f.done:
			return f.value, f.err
		case <-ctx.Done():
			return streamMembership{}, ErrConfigUnavailable
		}
	}
	f := &streamFetch{done: make(chan struct{})}
	m.pending = f
	m.mu.Unlock()
	f.value, f.err = c.fetchStreamMembership(ctx)
	m.mu.Lock()
	if f.err == nil {
		m.value = f.value
		m.fetched = time.Now()
	}
	m.pending = nil
	close(f.done)
	m.mu.Unlock()
	return f.value, f.err
}

func (c *Client) fetchStreamMembership(ctx context.Context) (streamMembership, error) {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	r, err := c.doRequest(ctx, http.MethodGet, c.baseURL+"/api/config")
	if err != nil {
		return streamMembership{}, ErrConfigUnavailable
	}
	defer r.Body.Close()
	if r.StatusCode != http.StatusOK {
		return streamMembership{}, ErrConfigUnavailable
	}
	const limit = 4 << 20
	data, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil || len(data) > limit {
		return streamMembership{}, ErrConfigUnavailable
	}
	m, ok := buildStreamMembership(data)
	if !ok {
		return streamMembership{}, ErrConfigUnavailable
	}
	return m, nil
}

func (c *Client) listStreamCameras(ctx context.Context) ([]Camera, error) {
	m, err := c.pinned().streamMembership(ctx, true)
	if err != nil {
		return nil, err
	}
	names := make([]string, 0, len(m.cameras))
	for name := range m.cameras {
		names = append(names, name)
	}
	sort.Strings(names)
	out := make([]Camera, 0, len(names))
	for _, name := range names {
		prefix := "/api/cameras/" + url.PathEscape(name)
		out = append(out, Camera{Name: name, SnapshotURL: prefix + "/snapshot", StreamURL: prefix + "/stream", StreamSources: slices.Clone(m.cameras[name])})
	}
	return out, nil
}

func (c *Client) ResolveStream(ctx context.Context, camera, source string) (*StreamRoute, error) {
	if !streamIdentifier.MatchString(camera) {
		return nil, ErrUnknownCamera
	}
	if source == "" {
		source = camera
	}
	if !streamIdentifier.MatchString(source) {
		return nil, ErrSourceNotAllowed
	}
	target := c.pinned()
	m, err := target.streamMembership(ctx, false)
	if err != nil {
		return nil, err
	}
	candidates, ok := m.cameras[camera]
	if !ok {
		return nil, ErrUnknownCamera
	}
	if !slices.Contains(candidates, source) {
		return nil, ErrSourceNotAllowed
	}
	u, err := url.Parse(target.baseURL)
	if err != nil || u.Host == "" {
		return nil, ErrNotConfigured
	}
	switch u.Scheme {
	case "http":
		u.Scheme = "ws"
	case "https":
		u.Scheme = "wss"
	default:
		return nil, ErrNotConfigured
	}
	return &StreamRoute{Source: source, WSBase: u.String(), Client: target}, nil
}
