package frigate

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

type Client struct {
	mu       sync.RWMutex
	baseURL  string
	username string
	password string
	// proxySecret is Frigate's proxy.auth_secret, which it wants from everyone
	// when another sign-in stands in front of it.
	proxySecret string
	httpClient  *http.Client
	streams     *streamCache
	streamTTL   time.Duration
	clips       *clipCache
}

func NewClient(baseURL string) *Client {
	jar, _ := cookiejar.New(nil)
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		streams: &streamCache{}, streamTTL: 30 * time.Second, clips: &clipCache{},
		httpClient: &http.Client{
			Timeout: 15 * time.Second,
			Jar:     jar,
		},
	}
}

func (c *Client) Configure(baseURL, username, password, proxySecret string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.baseURL = strings.TrimRight(baseURL, "/")
	c.username = username
	c.password = password
	c.proxySecret = proxySecret
	jar, _ := cookiejar.New(nil)
	c.httpClient = &http.Client{Timeout: 15 * time.Second, Jar: jar, Transport: proxySecretTransport{c.baseURL, proxySecret}}
	c.streams = &streamCache{}
	c.clips = &clipCache{}
}

// pinned creates a handle to one upstream generation, including its cookie jar.
func (c *Client) pinned() *Client {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return &Client{baseURL: c.baseURL, username: c.username, password: c.password, proxySecret: c.proxySecret, httpClient: c.httpClient, streams: c.streams, streamTTL: c.streamTTL, clips: c.clips}
}

func (c *Client) config() (string, string, string) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.baseURL, c.username, c.password
}

func (c *Client) BaseURL() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.baseURL
}

// proxySecretTransport adds the secret to requests for Frigate itself. A
// redirect to another server does not get it.
type proxySecretTransport struct{ baseURL, secret string }

func (t proxySecretTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	base, err := url.Parse(t.baseURL)
	if t.secret != "" && err == nil && r.URL.Scheme == base.Scheme && r.URL.Host == base.Host {
		r = r.Clone(r.Context())
		r.Header.Set(proxySecretHeader, t.secret)
	}
	return http.DefaultTransport.RoundTrip(r)
}

const proxySecretHeader = "X-Proxy-Secret"

// StreamHeader is what a websocket to Frigate has to send.
func (c *Client) StreamHeader() http.Header {
	c.mu.RLock()
	defer c.mu.RUnlock()
	header := http.Header{"X-Csrf-Token": {"1"}}
	if c.proxySecret != "" {
		header.Set(proxySecretHeader, c.proxySecret)
	}
	return header
}

func (c *Client) CookieJar() http.CookieJar {
	return c.pinned().httpClient.Jar
}

func (c *Client) Login(ctx context.Context) error {
	return c.pinned().login(ctx)
}

func (c *Client) ProxyGet(ctx context.Context, url string) (*http.Response, error) {
	return c.pinned().doRequest(ctx, http.MethodGet, url)
}

func (c *Client) login(ctx context.Context) error {
	base, user, pass := c.config()
	if user == "" || pass == "" {
		return nil
	}
	body, _ := json.Marshal(map[string]string{"user": user, "password": pass})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/login", bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("login request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-CSRF-TOKEN", "1")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("login failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("login returned %d", resp.StatusCode)
	}
	return nil
}

func (c *Client) newRequest(ctx context.Context, method, url string) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-CSRF-TOKEN", "1")
	return req, nil
}

func (c *Client) doRequest(ctx context.Context, method, url string) (*http.Response, error) {
	req, err := c.newRequest(ctx, method, url)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		resp.Body.Close()
		if err := c.login(ctx); err != nil {
			return nil, err
		}
		req, err = c.newRequest(ctx, method, url)
		if err != nil {
			return nil, err
		}
		return c.httpClient.Do(req)
	}
	return resp, nil
}

type FrigateConfig struct {
	Cameras map[string]json.RawMessage `json:"cameras"`
}

type Camera struct {
	Name          string   `json:"name"`
	SnapshotURL   string   `json:"snapshotUrl"`
	StreamURL     string   `json:"streamUrl"`
	StreamSources []string `json:"streamSources"`
}

type Event struct {
	ID           string  `json:"id"`
	Camera       string  `json:"camera"`
	Label        string  `json:"label"`
	TopScore     float64 `json:"top_score"`
	StartTime    float64 `json:"start_time"`
	EndTime      float64 `json:"end_time"`
	HasSnapshot  bool    `json:"has_snapshot"`
	HasClip      bool    `json:"has_clip"`
	ThumbnailURL string  `json:"thumbnailUrl"`
}

func (c *Client) Available(ctx context.Context) bool {
	c = c.pinned()
	base, _, _ := c.config()
	if base == "" {
		return false
	}
	resp, err := c.doRequest(ctx, http.MethodGet, base+"/api/version")
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

func (c *Client) ListCameras(ctx context.Context) ([]Camera, error) {
	return c.listStreamCameras(ctx)
}

func (c *Client) GetSnapshot(ctx context.Context, cameraName string, height int) ([]byte, string, error) {
	c = c.pinned()
	base, _, _ := c.config()
	if height <= 0 {
		height = 720
	}
	// The name goes into an address that is asked with the family's sign-in.
	if !streamIdentifier.MatchString(cameraName) {
		return nil, "", ErrUnknownCamera
	}
	known, err := c.streamMembership(ctx, false)
	if err != nil {
		return nil, "", err
	}
	if _, ok := known.cameras[cameraName]; !ok {
		return nil, "", ErrUnknownCamera
	}
	return c.picture(ctx, fmt.Sprintf("%s/api/%s/latest.jpg?h=%d", base, url.PathEscape(cameraName), min(height, 2160)))
}

// picture fetches an image and refuses anything else.
func (c *Client) picture(ctx context.Context, address string) ([]byte, string, error) {
	resp, err := c.doRequest(ctx, http.MethodGet, address)
	if err != nil {
		return nil, "", fmt.Errorf("camera server not reachable: %w", err)
	}
	defer resp.Body.Close()
	kind := resp.Header.Get("Content-Type")
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(kind, "image/") {
		return nil, "", fmt.Errorf("the camera server sent no picture (%d)", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 20<<20))
	return data, kind, err
}

var eventID = regexp.MustCompile(`^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$`)

// ErrUnknownEvent means the text is not the ID of a camera event.
var ErrUnknownEvent = errors.New("unknown camera event")

func (c *Client) GetEventThumbnail(ctx context.Context, id string) ([]byte, string, error) {
	if !eventID.MatchString(id) {
		return nil, "", ErrUnknownEvent
	}
	c = c.pinned()
	base, _, _ := c.config()
	return c.picture(ctx, base+"/api/events/"+id+"/thumbnail.jpg")
}

func (c *Client) ListEvents(ctx context.Context, limit int) ([]Event, error) {
	c = c.pinned()
	if limit <= 0 {
		limit = 20
	}
	base, _, _ := c.config()
	url := fmt.Sprintf("%s/api/events?limit=%d&has_snapshot=1", base, limit)
	resp, err := c.doRequest(ctx, http.MethodGet, url)
	if err != nil {
		return nil, fmt.Errorf("events request failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("events returned %d", resp.StatusCode)
	}

	var events []Event
	if err := json.NewDecoder(resp.Body).Decode(&events); err != nil {
		return nil, fmt.Errorf("decode events: %w", err)
	}

	for i := range events {
		events[i].ThumbnailURL = fmt.Sprintf("/api/cameras/events/%s/thumbnail", events[i].ID)
	}

	return events, nil
}
