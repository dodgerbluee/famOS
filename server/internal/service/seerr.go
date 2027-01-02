package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

type SeerrService struct {
	db     *db.DB
	client *http.Client
	cache  StatusCache[*SeerrStatus]
}

func NewSeerrService(database *db.DB) *SeerrService {
	return &SeerrService{
		db:     database,
		client: &http.Client{Timeout: 10 * time.Second, CheckRedirect: dropKeyElsewhere},
	}
}

// ErrNoSeerr means there is no media server to ask.
var ErrNoSeerr = errors.New("media requests are not set up")

type SeerrConfig struct {
	URL    string
	APIKey string
}

func (s *SeerrService) getConfig() (*SeerrConfig, error) {
	var url, apiKey string
	err := s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'seerr_url'`).Scan(&url)
	if err != nil || cleanSetting(url) == "" {
		return nil, ErrNoSeerr
	}
	s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'seerr_api_key'`).Scan(s.db.Secret(&apiKey))

	return &SeerrConfig{
		URL:    cleanSetting(url),
		APIKey: cleanSetting(apiKey),
	}, nil
}

type seerrRequestsResponse struct {
	PageInfo struct {
		Results int `json:"results"`
	} `json:"pageInfo"`
	Results []seerrRequest `json:"results"`
}

type seerrRequest struct {
	ID    int    `json:"id"`
	Type  string `json:"type"`
	Media struct {
		TmdbID int `json:"tmdbId"`
	} `json:"media"`
	RequestedBy struct {
		DisplayName string `json:"displayName"`
		Email       string `json:"email"`
	} `json:"requestedBy"`
}

type SeerrPendingItem struct {
	ID          int    `json:"id"`
	Title       string `json:"title"`
	MediaType   string `json:"mediaType"`
	RequestedBy string `json:"requestedBy"`
}

type SeerrStatus struct {
	Total        *int               `json:"total,omitempty"`
	Pending      int                `json:"pending"`
	Approved     int                `json:"approved"`
	PendingItems []SeerrPendingItem `json:"pendingItems"`
}

func (s *SeerrService) GetRequests(ctx context.Context) (*SeerrStatus, error) {
	cfg, err := s.getConfig()
	if err != nil {
		return nil, err
	}
	return s.cache.Get(ctx, cfg.URL+" "+cfg.APIKey, func(ctx context.Context) (*SeerrStatus, error) { return s.fetch(ctx, cfg) })
}

var (
	// ErrSeerrGone means somebody removed the request.
	ErrSeerrGone = errors.New("that request no longer exists")
	// ErrSeerrAnswered means somebody already approved or declined it.
	ErrSeerrAnswered = errors.New("that request was already answered")
)

// Approve lets a waiting request go ahead, so the media server fetches it.
func (s *SeerrService) Approve(ctx context.Context, id int) error {
	cfg, err := s.getConfig()
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, fmt.Sprintf("%s/api/v1/request/%d/approve", strings.TrimRight(cfg.URL, "/"), id), nil)
	if err != nil {
		return err
	}
	req.Header.Set("X-Api-Key", cfg.APIKey)
	// Even a failed or unanswered approval may have changed something.
	defer s.cache.Forget()
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		return nil
	case http.StatusNotFound:
		return ErrSeerrGone
	case http.StatusConflict:
		return ErrSeerrAnswered
	}
	return fmt.Errorf("seerr returned %d", resp.StatusCode)
}

// Check asks a media server that need not be saved.
func (s *SeerrService) Check(ctx context.Context, address, key string) error {
	_, err := s.fetchRequests(ctx, &SeerrConfig{URL: address, APIKey: key}, "pending")
	return err
}

func (s *SeerrService) fetch(ctx context.Context, cfg *SeerrConfig) (*SeerrStatus, error) {
	total, approvedCount, err := s.fetchRequestCounts(ctx, cfg)
	if err != nil {
		// Older or restricted integrations can still provide the existing breakdown.
		approvedCount, err = s.fetchCount(ctx, cfg, "approved")
		if err != nil {
			return nil, err
		}
	}

	pendingResp, err := s.fetchRequests(ctx, cfg, "pending")
	if err != nil {
		return nil, err
	}

	items := make([]SeerrPendingItem, 0, len(pendingResp.Results))
	for _, r := range pendingResp.Results {
		mediaType := r.Type
		title := s.fetchMediaTitle(ctx, cfg, mediaType, r.Media.TmdbID)
		requestor := r.RequestedBy.DisplayName
		if requestor == "" {
			requestor = r.RequestedBy.Email
		}
		items = append(items, SeerrPendingItem{
			ID:          r.ID,
			Title:       title,
			MediaType:   mediaType,
			RequestedBy: requestor,
		})
	}

	status := &SeerrStatus{
		Total:        total,
		Pending:      pendingResp.PageInfo.Results,
		Approved:     approvedCount,
		PendingItems: items,
	}
	return status, nil
}

func (s *SeerrService) fetchRequestCounts(ctx context.Context, cfg *SeerrConfig) (*int, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(cfg.URL, "/")+"/api/v1/request/count", nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("X-Api-Key", cfg.APIKey)
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, 0, fmt.Errorf("seerr request counts returned %d", resp.StatusCode)
	}
	var counts struct {
		Total    *int `json:"total"`
		Approved *int `json:"approved"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&counts); err != nil {
		return nil, 0, err
	}
	if counts.Total == nil || counts.Approved == nil {
		return nil, 0, fmt.Errorf("seerr request counts response is incomplete")
	}
	return counts.Total, *counts.Approved, nil
}

func (s *SeerrService) fetchCount(ctx context.Context, cfg *SeerrConfig, filter string) (int, error) {
	resp, err := s.fetchRequests(ctx, cfg, filter)
	if err != nil {
		return 0, err
	}
	return resp.PageInfo.Results, nil
}

func (s *SeerrService) fetchRequests(ctx context.Context, cfg *SeerrConfig, filter string) (*seerrRequestsResponse, error) {
	take := "1"
	if filter == "pending" {
		take = "20"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		cfg.URL+"/api/v1/request?take="+take+"&skip=0&sort=added&filter="+filter, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Api-Key", cfg.APIKey)

	resp, err := s.client.Do(req)
	if err != nil {
		logs.Warnf("seerr: %v", err)
		return nil, fmt.Errorf("Seerr is not answering")
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("seerr returned %d", resp.StatusCode)
	}

	var data seerrRequestsResponse
	if err := json.NewDecoder(resp.Body).Decode(&data); err != nil {
		return nil, fmt.Errorf("decode seerr response: %w", err)
	}
	return &data, nil
}

func (s *SeerrService) fetchMediaTitle(ctx context.Context, cfg *SeerrConfig, mediaType string, tmdbID int) string {
	if tmdbID == 0 {
		return "Untitled"
	}

	endpoint := "movie"
	if mediaType == "tv" {
		endpoint = "tv"
	}
	url := fmt.Sprintf("%s/api/v1/%s/%d", cfg.URL, endpoint, tmdbID)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "Unknown"
	}
	req.Header.Set("X-Api-Key", cfg.APIKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return "Unknown"
	}
	defer resp.Body.Close()

	var data struct {
		Title         string `json:"title"`
		Name          string `json:"name"`
		OriginalTitle string `json:"originalTitle"`
		OriginalName  string `json:"originalName"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&data); err != nil {
		return "Unknown"
	}

	if data.Title != "" {
		return data.Title
	}
	if data.Name != "" {
		return data.Name
	}
	if data.OriginalTitle != "" {
		return data.OriginalTitle
	}
	if data.OriginalName != "" {
		return data.OriginalName
	}
	return "Untitled"
}
