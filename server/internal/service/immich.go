package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

type ImmichService struct {
	db     *db.DB
	client *http.Client

	albumMu       sync.Mutex
	albumCache    []ImmichAsset
	albumCachedAt time.Time
	// albumGen counts cache changes. An album fetch that started before a
	// removal must not write the old list back over the updated cache.
	albumGen int
}

func NewImmichService(database *db.DB) *ImmichService {
	return &ImmichService{
		db:     database,
		client: &http.Client{Timeout: 30 * time.Second, CheckRedirect: dropKeyElsewhere},
	}
}

// ImmichSource is one configured Immich connection: a URL, an API key, and the
// album to pull from. Multiple sources (same account or different accounts) can
// be combined into the screensaver.
type ImmichSource struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	URL     string `json:"url"`
	APIKey  string `json:"apiKey"`
	AlbumID string `json:"albumId"`
	Enabled bool   `json:"enabled"`
}

type ImmichAsset struct {
	ID         string `json:"id"`
	CreatedAt  string `json:"createdAt"`
	SourceID   string `json:"sourceId"`
	SourceName string `json:"sourceName"`
	HasMotion  bool   `json:"hasMotion,omitempty"`
	motionID   string
}

func cleanSetting(s string) string {
	return strings.Trim(strings.TrimSpace(s), `"`)
}

// getSources returns the enabled sources used to build the screensaver feed.
func (s *ImmichService) getSources() ([]ImmichSource, error) {
	rows, err := s.db.Query(`SELECT id, name, url, api_key, album_id, enabled FROM immich_sources WHERE enabled = 1 ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	sources := []ImmichSource{}
	for rows.Next() {
		var src ImmichSource
		var enabled int
		if err := rows.Scan(&src.ID, &src.Name, &src.URL, s.db.Secret(&src.APIKey), &src.AlbumID, &enabled); err != nil {
			continue
		}
		src.Enabled = enabled == 1
		src.URL = cleanSetting(src.URL)
		src.APIKey = cleanSetting(src.APIKey)
		src.AlbumID = cleanSetting(src.AlbumID)
		sources = append(sources, src)
	}
	return sources, nil
}

// GetSourceByID returns a single source (enabled or not) for proxying assets.
func (s *ImmichService) GetSourceByID(id string) (*ImmichSource, error) {
	var src ImmichSource
	var enabled int
	err := s.db.QueryRow(`SELECT id, name, url, api_key, album_id, enabled FROM immich_sources WHERE id = ?`, id).
		Scan(&src.ID, &src.Name, &src.URL, s.db.Secret(&src.APIKey), &src.AlbumID, &enabled)
	if err != nil {
		return nil, fmt.Errorf("immich source not found")
	}
	src.Enabled = enabled == 1
	src.URL = cleanSetting(src.URL)
	src.APIKey = cleanSetting(src.APIKey)
	src.AlbumID = cleanSetting(src.AlbumID)
	return &src, nil
}

// ListSources returns every source (enabled or disabled) with real values,
// for the settings UI. The handler masks API keys before sending to clients.
func (s *ImmichService) ListSources() ([]ImmichSource, error) {
	rows, err := s.db.Query(`SELECT id, name, url, api_key, album_id, enabled FROM immich_sources ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	sources := []ImmichSource{}
	for rows.Next() {
		var src ImmichSource
		var enabled int
		if err := rows.Scan(&src.ID, &src.Name, &src.URL, s.db.Secret(&src.APIKey), &src.AlbumID, &enabled); err != nil {
			continue
		}
		src.Enabled = enabled == 1
		sources = append(sources, src)
	}
	return sources, nil
}

func (s *ImmichService) CreateSource(id, name, url, apiKey, albumID string, enabled bool) (*ImmichSource, error) {
	en := 0
	if enabled {
		en = 1
	}
	_, err := s.db.Exec(
		`INSERT INTO immich_sources (id, name, url, api_key, album_id, enabled) VALUES (?, ?, ?, ?, ?, ?)`,
		id, name, cleanSetting(url), s.db.Seal(cleanSetting(apiKey)), cleanSetting(albumID), en,
	)
	if err != nil {
		return nil, err
	}
	return s.GetSourceByID(id)
}

// UpdateSource applies only the fields the client provided. Empty strings for
// url/name/albumId mean "leave unchanged" (the masked API key is handled by the
// handler, which passes an empty apiKey to mean "keep existing").
func (s *ImmichService) UpdateSource(id, name, url, apiKey, albumID string, setEnabled, enabled bool) (*ImmichSource, error) {
	if apiKey == "" {
		var address, key string
		if err := s.db.QueryRow(`SELECT url, api_key FROM immich_sources WHERE id = ?`, id).Scan(&address, s.db.Secret(&key)); err != nil {
			return nil, err
		}
		if err := CheckKeptKey(key, address, cleanSetting(url)); err != nil {
			return nil, err
		}
	}
	if name != "" {
		s.db.Exec(`UPDATE immich_sources SET name = ? WHERE id = ?`, name, id)
	}
	if strings.TrimSpace(url) != "" {
		s.db.Exec(`UPDATE immich_sources SET url = ? WHERE id = ?`, cleanSetting(url), id)
	}
	if apiKey != "" {
		s.db.Exec(`UPDATE immich_sources SET api_key = ? WHERE id = ?`, s.db.Seal(cleanSetting(apiKey)), id)
	}
	if albumID != "" {
		s.db.Exec(`UPDATE immich_sources SET album_id = ? WHERE id = ?`, cleanSetting(albumID), id)
	}
	if setEnabled {
		en := 0
		if enabled {
			en = 1
		}
		s.db.Exec(`UPDATE immich_sources SET enabled = ? WHERE id = ?`, en, id)
	}
	return s.GetSourceByID(id)
}

// DeleteSource removes a source together with its photo reports, in one
// transaction.
func (s *ImmichService) DeleteSource(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM immich_photo_reports WHERE source_id = ?`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM immich_sources WHERE id = ?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// InvalidateCache clears the cached album photo list so the next request
// re-fetches from all sources. Call after sources are added/edited/removed.
func (s *ImmichService) InvalidateCache() {
	s.albumMu.Lock()
	s.albumCache = nil
	s.albumCachedAt = time.Time{}
	s.albumGen++
	s.albumMu.Unlock()
}

type searchResponse struct {
	Assets struct {
		Items []struct {
			ID          string `json:"id"`
			Type        string `json:"type"`
			FileCreated string `json:"fileCreatedAt"`
			LocalDate   string `json:"localDateTime"`
			MotionID    string `json:"livePhotoVideoId"`
		} `json:"items"`
	} `json:"assets"`
}

// GetAlbumPhotos aggregates photos from every enabled source. Assets are
// tagged with their source ID so the proxy endpoint can fetch them with the
// right credentials. Individual source failures are tolerated so one broken
// account does not blank the whole feed.
func (s *ImmichService) GetAlbumPhotos(ctx context.Context) ([]ImmichAsset, error) {
	s.albumMu.Lock()
	if s.albumCache != nil && time.Since(s.albumCachedAt) < time.Hour {
		photos := s.albumCache
		s.albumMu.Unlock()
		return photos, nil
	}
	gen := s.albumGen
	s.albumMu.Unlock()

	sources, err := s.getSources()
	if err != nil {
		return nil, err
	}
	if len(sources) == 0 {
		return nil, fmt.Errorf("no immich albums configured")
	}

	photos := make([]ImmichAsset, 0, 512)
	seen := make(map[string]struct{}, 512)
	var failures int

	for _, src := range sources {
		if src.URL == "" || src.AlbumID == "" {
			failures++
			continue
		}
		items, err := s.fetchAlbum(ctx, src)
		if err != nil {
			failures++
			continue
		}
		for _, item := range items {
			key := src.ID + ":" + item.ID
			if _, ok := seen[key]; ok {
				continue
			}
			seen[key] = struct{}{}
			photos = append(photos, ImmichAsset{ID: item.ID, CreatedAt: item.CreatedAt, SourceID: src.ID, SourceName: src.Name, HasMotion: item.MotionID != "", motionID: item.MotionID})
		}
	}

	// Only error out when every source failed, so partial failures still show.
	if len(photos) == 0 && failures == len(sources) {
		return nil, fmt.Errorf("could not reach any configured Immich album")
	}

	// A removal that happened while this fetch was in flight already updated
	// the cache; writing this older list back would undo it.
	s.albumMu.Lock()
	if gen == s.albumGen {
		s.albumCache = photos
		s.albumCachedAt = time.Now()
	}
	s.albumMu.Unlock()

	return photos, nil
}

type assetItem struct {
	ID        string
	CreatedAt string
	MotionID  string
}

func (s *ImmichService) fetchAlbum(ctx context.Context, src ImmichSource) ([]assetItem, error) {
	const pageSize = 500
	const maxPages = 20

	items := make([]assetItem, 0, pageSize)
	for page := 1; page <= maxPages; page++ {
		body, _ := json.Marshal(map[string]any{
			"albumIds": []string{src.AlbumID},
			"type":     "IMAGE",
			"size":     pageSize,
			"page":     page,
		})

		req, err := http.NewRequestWithContext(ctx, http.MethodPost,
			src.URL+"/api/search/metadata", bytes.NewReader(body))
		if err != nil {
			return nil, err
		}
		req.Header.Set("x-api-key", src.APIKey)
		req.Header.Set("Content-Type", "application/json")

		resp, err := s.client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("immich unreachable: %w", err)
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("immich returned %d", resp.StatusCode)
		}

		var result searchResponse
		if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
			resp.Body.Close()
			return nil, fmt.Errorf("decode immich response: %w", err)
		}
		resp.Body.Close()

		for _, it := range result.Assets.Items {
			createdAt := it.FileCreated
			if createdAt == "" {
				createdAt = it.LocalDate
			}
			items = append(items, assetItem{ID: it.ID, CreatedAt: createdAt, MotionID: it.MotionID})
		}

		if len(result.Assets.Items) < pageSize {
			break
		}
	}
	return items, nil
}

type TestResult struct {
	OK         bool   `json:"ok"`
	Message    string `json:"message"`
	AlbumName  string `json:"albumName,omitempty"`
	PhotoCount int    `json:"photoCount,omitempty"`
}

// TestSource verifies a saved source by ID.
func (s *ImmichService) TestSource(ctx context.Context, id string) TestResult {
	src, err := s.GetSourceByID(id)
	if err != nil {
		return TestResult{Message: err.Error()}
	}
	return s.testConfig(ctx, *src)
}

// TestConfig verifies an unsaved source (used by the "add" form before saving).
func (s *ImmichService) TestConfig(ctx context.Context, url, apiKey, albumID string) TestResult {
	return s.testConfig(ctx, ImmichSource{
		URL:     cleanSetting(url),
		APIKey:  cleanSetting(apiKey),
		AlbumID: cleanSetting(albumID),
	})
}

func (s *ImmichService) testConfig(ctx context.Context, src ImmichSource) TestResult {
	if src.URL == "" {
		return TestResult{Message: "Immich URL is required"}
	}

	if src.AlbumID == "" {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, src.URL+"/api/albums", nil)
		if err != nil {
			return TestResult{Message: err.Error()}
		}
		req.Header.Set("x-api-key", src.APIKey)
		resp, err := s.client.Do(req)
		if err != nil {
			return TestResult{Message: fmt.Sprintf("Cannot reach Immich: %v", err)}
		}
		resp.Body.Close()
		if resp.StatusCode == 401 {
			return TestResult{Message: "Invalid API key"}
		}
		if resp.StatusCode != 200 {
			return TestResult{Message: fmt.Sprintf("Immich returned %d", resp.StatusCode)}
		}
		return TestResult{OK: true, Message: "Connected to Immich (no album configured)"}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		src.URL+"/api/albums/"+src.AlbumID, nil)
	if err != nil {
		return TestResult{Message: err.Error()}
	}
	req.Header.Set("x-api-key", src.APIKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return TestResult{Message: fmt.Sprintf("Cannot reach Immich: %v", err)}
	}
	defer resp.Body.Close()

	if resp.StatusCode == 401 {
		return TestResult{Message: "Invalid API key"}
	}
	if resp.StatusCode == 404 {
		return TestResult{Message: "Album not found — check the album ID"}
	}
	if resp.StatusCode != 200 {
		return TestResult{Message: fmt.Sprintf("Immich returned %d", resp.StatusCode)}
	}

	var album struct {
		AlbumName  string `json:"albumName"`
		AssetCount int    `json:"assetCount"`
	}
	json.NewDecoder(resp.Body).Decode(&album)

	message := fmt.Sprintf("Connected — album \"%s\" with %d assets", album.AlbumName, album.AssetCount)
	if warning, warned := s.checkAlbumRemovalPermission(ctx, src); warned {
		message += " " + warning
	}

	return TestResult{
		OK:         true,
		Message:    message,
		AlbumName:  album.AlbumName,
		PhotoCount: album.AssetCount,
	}
}

// checkAlbumRemovalPermission asks Immich what the key may do, so the test can
// warn when the key cannot take photos out of albums. It reports false when the
// check itself fails or names no permissions, leaving the connection message
// as it is.
func (s *ImmichService) checkAlbumRemovalPermission(ctx context.Context, src ImmichSource) (string, bool) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, src.URL+"/api/api-keys/me", nil)
	if err != nil {
		return "", false
	}
	req.Header.Set("x-api-key", src.APIKey)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", false
	}
	var result struct {
		Permissions *[]string `json:"permissions"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil || result.Permissions == nil {
		return "", false
	}
	for _, permission := range *result.Permissions {
		if permission == "all" || permission == "albumAsset.delete" {
			return "", false
		}
	}
	return "This key cannot remove photos from the album until it has the albumAsset.delete permission.", true
}

// ErrImmichPhotoNotFound covers photos outside the chosen albums, which nobody
// here may look at with the family's key.
var ErrImmichPhotoNotFound = errors.New("photo not found in the album")

// albumPhoto finds a photo and its source, if that album is shown here.
func (s *ImmichService) albumPhoto(ctx context.Context, sourceID, assetID string) (*ImmichSource, ImmichAsset, error) {
	src, err := s.GetSourceByID(sourceID)
	if err != nil || !src.Enabled || src.URL == "" {
		return nil, ImmichAsset{}, ErrImmichPhotoNotFound
	}
	photos, err := s.GetAlbumPhotos(ctx)
	if err != nil {
		return nil, ImmichAsset{}, err
	}
	for _, photo := range photos {
		if photo.SourceID == sourceID && photo.ID == assetID {
			return src, photo, nil
		}
	}
	return nil, ImmichAsset{}, ErrImmichPhotoNotFound
}

// ── Photo reports ──

// ImmichPhotoReport is one "this photo should not be shown" report. The album
// name and photo date are copied from the album data at report time, so the
// review list still makes sense if the source is edited or removed later.
// AlbumNames lists the enabled sources whose album currently contains the
// photo; when none match or the album cannot be loaded it holds the report's
// own source name.
type ImmichPhotoReport struct {
	ID             string   `json:"id"`
	SourceID       string   `json:"sourceId"`
	AssetID        string   `json:"assetId"`
	SourceName     string   `json:"sourceName"`
	PhotoCreatedAt string   `json:"photoCreatedAt"`
	Status         string   `json:"status"`
	ReportedAt     string   `json:"reportedAt"`
	ResolvedAt     string   `json:"resolvedAt,omitempty"`
	AlbumNames     []string `json:"albumNames"`
}

// ReportPhoto records that the photo on screen should not be shown. Only a
// photo in the current album may be reported, and its album name and photo
// date come from the album data, not the caller. A photo that already has a
// pending report keeps that single report, and created is false.
func (s *ImmichService) ReportPhoto(ctx context.Context, sourceID, assetID string) (*ImmichPhotoReport, bool, error) {
	src, photo, err := s.albumPhoto(ctx, sourceID, assetID)
	if err != nil {
		return nil, false, err
	}

	var existing ImmichPhotoReport
	err = s.db.QueryRow(`SELECT id, source_id, asset_id, source_name, photo_created_at, status, reported_at, COALESCE(resolved_at, '')
		FROM immich_photo_reports WHERE source_id = ? AND asset_id = ? AND status = 'pending'`,
		sourceID, assetID).
		Scan(&existing.ID, &existing.SourceID, &existing.AssetID, &existing.SourceName,
			&existing.PhotoCreatedAt, &existing.Status, &existing.ReportedAt, &existing.ResolvedAt)
	if err == nil {
		return &existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	report := ImmichPhotoReport{
		ID:             uuid.NewString(),
		SourceID:       sourceID,
		AssetID:        assetID,
		SourceName:     src.Name,
		PhotoCreatedAt: photo.CreatedAt,
		Status:         "pending",
	}
	_, err = s.db.Exec(`INSERT INTO immich_photo_reports (id, source_id, asset_id, source_name, photo_created_at)
		VALUES (?, ?, ?, ?, ?)`,
		report.ID, report.SourceID, report.AssetID, report.SourceName, report.PhotoCreatedAt)
	if err != nil {
		return nil, false, err
	}
	return &report, true, nil
}

// ListPendingReports returns every pending report, newest first, with the
// names of the albums that currently contain each photo. The album is loaded
// best-effort: when it cannot be loaded or nothing matches, the report's own
// source name is used, so listing works even when Immich is unreachable.
func (s *ImmichService) ListPendingReports(ctx context.Context) ([]ImmichPhotoReport, error) {
	rows, err := s.db.Query(`SELECT id, source_id, asset_id, source_name, photo_created_at, status, reported_at, COALESCE(resolved_at, '')
		FROM immich_photo_reports WHERE status = 'pending' ORDER BY reported_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	reports := []ImmichPhotoReport{}
	for rows.Next() {
		var report ImmichPhotoReport
		if err := rows.Scan(&report.ID, &report.SourceID, &report.AssetID, &report.SourceName,
			&report.PhotoCreatedAt, &report.Status, &report.ReportedAt, &report.ResolvedAt); err != nil {
			continue
		}
		reports = append(reports, report)
	}

	photos, _ := s.GetAlbumPhotos(ctx)
	for i := range reports {
		names := []string{}
		seen := map[string]struct{}{}
		for _, photo := range photos {
			if photo.ID != reports[i].AssetID {
				continue
			}
			if _, ok := seen[photo.SourceName]; ok {
				continue
			}
			seen[photo.SourceName] = struct{}{}
			names = append(names, photo.SourceName)
		}
		if len(names) == 0 {
			names = []string{reports[i].SourceName}
		}
		reports[i].AlbumNames = names
	}
	return reports, nil
}

// ErrImmichReportNotFound covers an unknown or already resolved report.
var ErrImmichReportNotFound = errors.New("report not found")

// ResolveReport closes one pending report as ignored. The photo stays in the
// album, and the photo may be reported again later.
func (s *ImmichService) ResolveReport(id string) error {
	result, err := s.db.Exec(`UPDATE immich_photo_reports SET status = 'ignored', resolved_at = CURRENT_TIMESTAMP
		WHERE id = ? AND status = 'pending'`, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return ErrImmichReportNotFound
	}
	return nil
}

// AlbumRemovalError is a photo a source's album refused to give up. The
// message names the album and says what to do; it never carries the API key or
// Immich's raw output.
type AlbumRemovalError struct {
	SourceName string
	Message    string
}

func (e *AlbumRemovalError) Error() string { return e.Message }

// removalTarget is one album to call: sources that share a URL and album are
// merged, so one successful call covers all of them.
type removalTarget struct {
	url       string
	albumID   string
	apiKey    string
	name      string
	sourceIDs []string
}

// RemoveReport takes a reported photo out of its Immich album. The photo is
// never deleted from Immich, only removed from the album. Every enabled source
// whose album currently contains the photo is cleared of it, plus the source
// the report came from, each with its own URL, key and album. When every album
// succeeds, this report and any other pending report for the same photo from
// the handled sources are resolved, and the photo leaves the cached album so
// the next album request and the photo and motion proxies no longer serve it.
// When any album fails, the report stays pending and an AlbumRemovalError says
// what to do; trying again works because a photo Immich already lost counts as
// removed.
func (s *ImmichService) RemoveReport(ctx context.Context, id string) error {
	var sourceID, assetID string
	err := s.db.QueryRow(`SELECT source_id, asset_id FROM immich_photo_reports WHERE id = ? AND status = 'pending'`, id).
		Scan(&sourceID, &assetID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrImmichReportNotFound
		}
		return err
	}

	targets, err := s.removalTargets(ctx, sourceID, assetID)
	if err != nil {
		return err
	}

	// The Immich calls happen before the database changes, so no transaction
	// is held open across them.
	var handled []string
	called := map[string]struct{}{}
	for _, target := range targets {
		pair := target.url + "|" + target.albumID
		if _, ok := called[pair]; !ok {
			called[pair] = struct{}{}
			if err := s.removeAlbumAsset(ctx, target, assetID); err != nil {
				return err
			}
		}
		handled = append(handled, target.sourceIDs...)
	}

	s.dropFromCache(assetID, handled)
	return s.resolveRemoval(id, assetID, handled)
}

// removalTargets works out which albums to call for a photo: every enabled
// source whose album currently contains the photo, plus the source the report
// came from, even when that source is disabled. Sources sharing a URL and
// album merge into one target.
func (s *ImmichService) removalTargets(ctx context.Context, sourceID, assetID string) ([]removalTarget, error) {
	// Cached album entries come from enabled sources only, so a cached entry
	// for the photo names an enabled source whose album holds it.
	photoSources := map[string]struct{}{}
	if photos, err := s.GetAlbumPhotos(ctx); err == nil {
		for _, photo := range photos {
			if photo.ID == assetID {
				photoSources[photo.SourceID] = struct{}{}
			}
		}
	}

	include := map[string]ImmichSource{}
	sources, err := s.getSources()
	if err != nil {
		return nil, err
	}
	for _, src := range sources {
		if _, ok := photoSources[src.ID]; ok {
			include[src.ID] = src
		}
	}
	if report, err := s.GetSourceByID(sourceID); err == nil {
		include[sourceID] = *report
	}

	targets := []removalTarget{}
	byPair := map[string]int{}
	for _, src := range include {
		if src.URL == "" || src.AlbumID == "" {
			continue
		}
		pair := src.URL + "|" + src.AlbumID
		if at, ok := byPair[pair]; ok {
			targets[at].sourceIDs = append(targets[at].sourceIDs, src.ID)
			continue
		}
		byPair[pair] = len(targets)
		targets = append(targets, removalTarget{
			url: src.URL, albumID: src.AlbumID, apiKey: src.APIKey,
			name: src.Name, sourceIDs: []string{src.ID},
		})
	}
	return targets, nil
}

// removeAlbumAsset removes one photo from one album through the Immich API.
// Only the album membership changes; the photo itself stays in Immich.
func (s *ImmichService) removeAlbumAsset(ctx context.Context, target removalTarget, assetID string) error {
	refuse := func(message string) error {
		return &AlbumRemovalError{SourceName: target.name, Message: message}
	}

	body, _ := json.Marshal(map[string]any{"ids": []string{assetID}})
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete,
		target.url+"/api/albums/"+url.PathEscape(target.albumID)+"/assets", bytes.NewReader(body))
	if err != nil {
		return refuse(fmt.Sprintf("Could not remove the photo from the album \"%s\".", target.name))
	}
	req.Header.Set("x-api-key", target.apiKey)
	req.Header.Set("Content-Type", "application/json")

	resp, err := s.client.Do(req)
	if err != nil {
		return refuse(fmt.Sprintf("Could not reach the album \"%s\". Check the Immich URL in Settings and try again.", target.name))
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return refuse(fmt.Sprintf("The Immich API key for \"%s\" is not valid. Open the source in Settings and save a working key.", target.name))
	case http.StatusForbidden:
		return refuse(fmt.Sprintf("The API key for \"%s\" cannot remove photos from albums. Give it the albumAsset.delete permission in Immich.", target.name))
	case http.StatusBadRequest:
		return refuse(fmt.Sprintf("The API key for \"%s\" cannot edit that album. Check the album in Immich.", target.name))
	default:
		return refuse(fmt.Sprintf("Immich could not remove the photo from the album \"%s\". Try again.", target.name))
	}

	// Immich answers 200 with one entry per requested id. The entry decides
	// the outcome; the status alone is not success.
	var entries []struct {
		ID      string `json:"id"`
		Success bool   `json:"success"`
		Error   string `json:"error"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&entries); err != nil {
		return refuse(fmt.Sprintf("Immich could not remove the photo from the album \"%s\". Try again.", target.name))
	}
	for _, entry := range entries {
		if entry.ID != assetID {
			continue
		}
		switch {
		case entry.Success:
			return nil
		case entry.Error == "not_found":
			// Already out of the album, which is what removal wanted.
			return nil
		case entry.Error == "no_permission":
			return refuse(fmt.Sprintf("The API key for \"%s\" cannot remove photos from albums. Give it the albumAsset.delete permission in Immich.", target.name))
		default:
			return refuse(fmt.Sprintf("Immich could not remove the photo from the album \"%s\". Try again.", target.name))
		}
	}
	return refuse(fmt.Sprintf("Immich could not remove the photo from the album \"%s\". Try again.", target.name))
}

// dropFromCache takes the photo out of the cached album for the handled
// sources. The shared cached slice is replaced, never modified in place, and
// the cache generation moves so an album fetch that began before this removal
// cannot write the old list back.
func (s *ImmichService) dropFromCache(assetID string, handled []string) {
	s.albumMu.Lock()
	defer s.albumMu.Unlock()
	s.albumGen++
	if s.albumCache == nil {
		return
	}
	kept := make([]ImmichAsset, 0, len(s.albumCache))
	for _, photo := range s.albumCache {
		if photo.ID == assetID {
			dropped := false
			for _, sourceID := range handled {
				if photo.SourceID == sourceID {
					dropped = true
					break
				}
			}
			if dropped {
				continue
			}
		}
		kept = append(kept, photo)
	}
	s.albumCache = kept
}

// resolveRemoval resolves the report and any other pending report for the
// same photo from the handled sources, in one transaction.
func (s *ImmichService) resolveRemoval(id, assetID string, handled []string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	result, err := tx.Exec(`UPDATE immich_photo_reports SET status = 'removed', resolved_at = CURRENT_TIMESTAMP
		WHERE id = ? AND status = 'pending'`, id)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		// Someone resolved this report while the albums were being called.
		return ErrImmichReportNotFound
	}
	for _, sourceID := range handled {
		if _, err := tx.Exec(`UPDATE immich_photo_reports SET status = 'removed', resolved_at = CURRENT_TIMESTAMP
			WHERE asset_id = ? AND source_id = ? AND status = 'pending'`, assetID, sourceID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *ImmichService) ProxyAsset(ctx context.Context, sourceID, assetID, size string) (io.ReadCloser, string, error) {
	src, photo, err := s.albumPhoto(ctx, sourceID, assetID)
	if err != nil {
		return nil, "", err
	}

	switch size {
	case "thumbnail", "preview":
	default:
		size = "preview"
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		src.URL+"/api/assets/"+url.PathEscape(photo.ID)+"/thumbnail?size="+size, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("x-api-key", src.APIKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, "", fmt.Errorf("immich unreachable: %w", err)
	}

	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, "", fmt.Errorf("immich returned %d", resp.StatusCode)
	}
	kind := resp.Header.Get("Content-Type")
	if !strings.HasPrefix(kind, "image/") {
		resp.Body.Close()
		return nil, "", errors.New("immich sent no picture")
	}

	return resp.Body, kind, nil
}

var ErrImmichMotionNotFound = errors.New("Live Photo clip not found")

// ProxyMotion resolves a still photo from the screensaver album before opening
// its paired clip with the credentials of that photo's source.
func (s *ImmichService) ProxyMotion(ctx context.Context, sourceID, assetID, byteRange string) (*http.Response, error) {
	src, photo, err := s.albumPhoto(ctx, sourceID, assetID)
	if errors.Is(err, ErrImmichPhotoNotFound) || err == nil && !photo.HasMotion {
		return nil, ErrImmichMotionNotFound
	}
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet,
		src.URL+"/api/assets/"+url.PathEscape(photo.motionID)+"/video/playback", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("x-api-key", src.APIKey)
	if byteRange != "" {
		req.Header.Set("Range", byteRange)
	}
	return s.client.Do(req)
}
