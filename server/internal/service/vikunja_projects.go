package service

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type VikunjaProject struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

func (s *VikunjaService) GetProjects(ctx context.Context) ([]VikunjaProject, error) {
	internal, err := s.fetchProjects(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]VikunjaProject, len(internal))
	for i, p := range internal {
		out[i] = VikunjaProject{ID: p.ID, Title: p.Title}
	}
	return out, nil
}

// Check asks a Vikunja server that need not be saved.
func (s *VikunjaService) Check(ctx context.Context, address, key string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(address, "/")+"/api/v1/projects", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := s.client.Do(req)
	if err != nil {
		return fmt.Errorf("Vikunja is not answering")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Vikunja answered with %d", resp.StatusCode)
	}
	return nil
}

func (s *VikunjaService) fetchProjects(ctx context.Context) ([]vikunjaProject, error) {
	resp, err := s.doRequest(ctx, http.MethodGet, "/api/v1/projects", nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("vikunja projects returned %d", resp.StatusCode)
	}

	var projects []vikunjaProject
	json.NewDecoder(resp.Body).Decode(&projects)
	return projects, nil
}

func (s *VikunjaService) CreateProject(ctx context.Context, title string, parentProjectID int64) (int64, error) {
	resp, err := s.doRequest(ctx, http.MethodPut, "/api/v1/projects", map[string]any{
		"title":             title,
		"parent_project_id": parentProjectID,
	})
	if err != nil {
		return 0, fmt.Errorf("vikunja create project failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		respBody, _ := io.ReadAll(resp.Body)
		return 0, fmt.Errorf("vikunja create project returned %d: %s", resp.StatusCode, string(respBody))
	}

	var result struct {
		ID int64 `json:"id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return 0, fmt.Errorf("decode vikunja project response: %w", err)
	}
	return result.ID, nil
}

func (s *VikunjaService) UpdateProject(ctx context.Context, projectID int64, title string) error {
	resp, err := s.doRequest(ctx, http.MethodPost, fmt.Sprintf("/api/v1/projects/%d", projectID), map[string]any{
		"title": title,
	})
	if err != nil {
		return fmt.Errorf("vikunja update project failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("vikunja update project returned %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}

func (s *VikunjaService) DeleteProject(ctx context.Context, projectID int64) error {
	resp, err := s.doRequest(ctx, http.MethodDelete, fmt.Sprintf("/api/v1/projects/%d", projectID), nil)
	if err != nil {
		return fmt.Errorf("vikunja delete project failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusNoContent {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("vikunja delete project returned %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}
