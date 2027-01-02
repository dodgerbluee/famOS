package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

type GatusService struct {
	db     *db.DB
	client *http.Client
	cache  StatusCache[*GatusStatus]
	recent gatusHistory
}

func NewGatusService(database *db.DB) *GatusService {
	return &GatusService{
		db:     database,
		client: &http.Client{Timeout: 10 * time.Second},
	}
}

type GatusEndpoint struct {
	Name    string        `json:"name"`
	Group   string        `json:"group"`
	Key     string        `json:"key"`
	Results []GatusResult `json:"results"`
}

type GatusResult struct {
	Status    int       `json:"status"`
	Hostname  string    `json:"hostname"`
	Duration  int64     `json:"duration"`
	Success   bool      `json:"success"`
	Timestamp time.Time `json:"timestamp"`
}

type GatusStatus struct {
	Total    int                   `json:"total"`
	Healthy  int                   `json:"healthy"`
	Unstable int                   `json:"unstable"`
	Failing  int                   `json:"failing"`
	Services []GatusServiceSummary `json:"services"`
}

type GatusServiceSummary struct {
	Name   string `json:"name"`
	Group  string `json:"group"`
	Status string `json:"status"`
}

// ErrNoGatus means there is no status page to ask.
var ErrNoGatus = errors.New("service status is not set up")

func (s *GatusService) getURL() (string, error) {
	var raw string
	err := s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'gatus_url'`).Scan(&raw)
	if err != nil || cleanSetting(raw) == "" {
		return "", ErrNoGatus
	}
	return cleanSetting(raw), nil
}

func (s *GatusService) GetStatus(ctx context.Context) (*GatusStatus, error) {
	baseURL, err := s.getURL()
	if err != nil {
		return nil, err
	}
	return s.cache.Get(ctx, baseURL, func(ctx context.Context) (*GatusStatus, error) { return s.fetch(ctx, baseURL, &s.recent) })
}

// Check asks a status page that need not be saved.
func (s *GatusService) Check(ctx context.Context, address string) error {
	_, err := s.fetch(ctx, address, &gatusHistory{})
	return err
}

// fetch reads the status feed. A Gatus with a sign-in refuses that, so its
// metrics page, which has none, is read instead.
func (s *GatusService) fetch(ctx context.Context, baseURL string, recent *gatusHistory) (*GatusStatus, error) {
	resp, err := s.get(ctx, baseURL+"/api/v1/endpoints/statuses")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		return s.fetchMetrics(ctx, baseURL, recent)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("gatus returned %d", resp.StatusCode)
	}

	var endpoints []GatusEndpoint
	if err := json.NewDecoder(resp.Body).Decode(&endpoints); err != nil {
		return nil, fmt.Errorf("decode gatus response: %w", err)
	}

	services := make([]GatusServiceSummary, 0, len(endpoints))
	for _, ep := range endpoints {
		services = append(services, GatusServiceSummary{Name: ep.Name, Group: ep.Group, Status: classifyHealth(ep.Results)})
	}
	return countServices(services), nil
}

func (s *GatusService) get(ctx context.Context, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		logs.Warnf("gatus: %v", err)
		return nil, fmt.Errorf("Gatus is not answering")
	}
	return resp, nil
}

func countServices(services []GatusServiceSummary) *GatusStatus {
	status := &GatusStatus{Total: len(services), Services: services}
	for _, service := range services {
		switch service.Status {
		case "healthy":
			status.Healthy++
		case "unstable":
			status.Unstable++
		case "failing":
			status.Failing++
		}
	}
	return status
}

func classifyHealth(results []GatusResult) string {
	if len(results) == 0 {
		return "healthy"
	}
	if !results[len(results)-1].Success {
		return "failing"
	}
	for _, r := range results {
		if !r.Success {
			return "unstable"
		}
	}
	return "healthy"
}
