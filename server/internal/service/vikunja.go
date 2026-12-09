package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/sandershome/server/internal/db"
)

type VikunjaService struct {
	db     *db.DB
	client *http.Client

	mu        sync.RWMutex
	cachedURL string
	cachedKey string
}

func NewVikunjaService(database *db.DB) *VikunjaService {
	return &VikunjaService{
		db:     database,
		client: &http.Client{Timeout: 8 * time.Second},
	}
}

func (s *VikunjaService) InvalidateConfig() {
	s.mu.Lock()
	s.cachedURL = ""
	s.cachedKey = ""
	s.mu.Unlock()
}

type VikunjaTask struct {
	StartDate   string          `json:"startDate,omitempty"`
	ID          int64           `json:"id"`
	Title       string          `json:"title"`
	Description string          `json:"description,omitempty"`
	Done        bool            `json:"done"`
	DoneAt      string          `json:"-"`
	Recurring   bool            `json:"recurring,omitempty"`
	RepeatAfter int64           `json:"-"`
	RepeatMode  int             `json:"-"`
	EndDate     string          `json:"-"`
	Reminders   json.RawMessage `json:"-"`
	Priority    int             `json:"priority"`
	DueDate     string          `json:"dueDate,omitempty"`
	CreatedAt   string          `json:"createdAt,omitempty"`
	ProjectID   int64           `json:"projectId"`
	ProjectName string          `json:"projectName,omitempty"`
	BucketID    int64           `json:"bucketId,omitempty"`
	Labels      []string        `json:"labels,omitempty"`
}

type VikunjaStatus struct {
	Total    int           `json:"total"`
	Overdue  int           `json:"overdue"`
	DueToday int           `json:"dueToday"`
	HighPrio int           `json:"highPrio"`
	Tasks    []VikunjaTask `json:"tasks"`
}

func (s *VikunjaService) configOrErr() (string, string, error) {
	s.mu.RLock()
	if s.cachedURL != "" && s.cachedKey != "" {
		url, key := s.cachedURL, s.cachedKey
		s.mu.RUnlock()
		return url, key, nil
	}
	s.mu.RUnlock()

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cachedURL != "" && s.cachedKey != "" {
		return s.cachedURL, s.cachedKey, nil
	}

	var rawURL, rawKey string
	s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'vikunja_url'`).Scan(&rawURL)
	s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'vikunja_api_key'`).Scan(&rawKey)

	var url, key string
	json.Unmarshal([]byte(rawURL), &url)
	json.Unmarshal([]byte(rawKey), &key)
	url = strings.TrimRight(url, "/")

	if url == "" {
		return "", "", fmt.Errorf("Vikunja URL not configured")
	}
	if key == "" {
		return "", "", fmt.Errorf("Vikunja API key not configured")
	}
	s.cachedURL, s.cachedKey = url, key
	return url, key, nil
}

func (s *VikunjaService) config() (string, string) {
	url, key, _ := s.configOrErr()
	return url, key
}

func (s *VikunjaService) doRequest(ctx context.Context, method, path string, body any) (*http.Response, error) {
	baseURL, apiKey, err := s.configOrErr()
	if err != nil {
		return nil, err
	}

	var bodyReader io.Reader
	if body != nil {
		bodyJSON, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		bodyReader = bytes.NewReader(bodyJSON)
	}

	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	return s.client.Do(req)
}

func (s *VikunjaService) excludedProjects() map[int64]bool {
	var raw string
	s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'vikunja_excluded_projects'`).Scan(&raw)
	var ids []int64
	json.Unmarshal([]byte(raw), &ids)
	m := make(map[int64]bool, len(ids))
	for _, id := range ids {
		m[id] = true
	}
	return m
}

func (s *VikunjaService) GetTasks(ctx context.Context) (*VikunjaStatus, error) {
	baseURL, apiKey := s.config()
	if baseURL == "" {
		return nil, fmt.Errorf("Vikunja URL not configured")
	}
	if apiKey == "" {
		return nil, fmt.Errorf("Vikunja API key not configured")
	}

	tasks, err := s.fetchTasks(ctx, baseURL, apiKey)
	if err != nil {
		return nil, err
	}

	projects, _ := s.fetchProjects(ctx, baseURL, apiKey)
	projectMap := make(map[int64]string)
	for _, p := range projects {
		projectMap[p.ID] = p.Title
	}

	excluded := s.excludedProjects()

	now := time.Now()
	todayEnd := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 59, 0, now.Location())

	status := &VikunjaStatus{}
	for i := range tasks {
		if tasks[i].Done {
			continue
		}
		if excluded[tasks[i].ProjectID] {
			continue
		}
		if name, ok := projectMap[tasks[i].ProjectID]; ok {
			tasks[i].ProjectName = name
		}

		status.Total++
		if tasks[i].Priority >= 3 {
			status.HighPrio++
		}
		if tasks[i].DueDate != "" {
			due, err := time.Parse(time.RFC3339, tasks[i].DueDate)
			if err == nil {
				if due.Before(now) {
					status.Overdue++
				} else if due.Before(todayEnd) {
					status.DueToday++
				}
			}
		}
		status.Tasks = append(status.Tasks, tasks[i])
	}

	if status.Tasks == nil {
		status.Tasks = []VikunjaTask{}
	}
	return status, nil
}

type VikunjaProject struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

func (s *VikunjaService) GetProjects(ctx context.Context) ([]VikunjaProject, error) {
	baseURL, apiKey := s.config()
	if baseURL == "" {
		return nil, fmt.Errorf("Vikunja URL not configured")
	}
	if apiKey == "" {
		return nil, fmt.Errorf("Vikunja API key not configured")
	}
	internal, err := s.fetchProjects(ctx, baseURL, apiKey)
	if err != nil {
		return nil, err
	}
	out := make([]VikunjaProject, len(internal))
	for i, p := range internal {
		out[i] = VikunjaProject{ID: p.ID, Title: p.Title}
	}
	return out, nil
}

type vikunjaAPITask struct {
	StartDate   string          `json:"start_date"`
	EndDate     string          `json:"end_date"`
	Reminders   json.RawMessage `json:"reminders"`
	ID          int64           `json:"id"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	Done        bool            `json:"done"`
	Priority    int             `json:"priority"`
	DueDate     string          `json:"due_date"`
	ProjectID   int64           `json:"project_id"`
	BucketID    int64           `json:"bucket_id"`
	CreatedAt   string          `json:"created"`
	DoneAt      string          `json:"done_at"`
	RepeatAfter int64           `json:"repeat_after"`
	RepeatMode  int             `json:"repeat_mode"`
}

const VikunjaMonthlyRepeatMode = 1

func apiTaskToTask(t vikunjaAPITaskWithLabels) VikunjaTask {
	task := VikunjaTask{
		ID:          t.ID,
		Title:       t.Title,
		Description: t.Description,
		Done:        t.Done,
		DoneAt:      t.DoneAt,
		Recurring:   t.RepeatAfter > 0 || t.RepeatMode == VikunjaMonthlyRepeatMode,
		RepeatAfter: t.RepeatAfter,
		RepeatMode:  t.RepeatMode,
		EndDate:     t.EndDate,
		Reminders:   t.Reminders,
		Priority:    t.Priority,
		ProjectID:   t.ProjectID,
		BucketID:    t.BucketID,
		CreatedAt:   t.CreatedAt,
	}
	if t.DueDate != "" && t.DueDate != "0001-01-01T00:00:00Z" {
		task.DueDate = t.DueDate
	}
	if t.StartDate != "0001-01-01T00:00:00Z" {
		task.StartDate = t.StartDate
	}
	for _, label := range t.Labels {
		task.Labels = append(task.Labels, label.Title)
	}
	return task
}

func (s *VikunjaService) GetTask(ctx context.Context, taskID int64) (*VikunjaTask, error) {
	resp, err := s.doRequest(ctx, http.MethodGet, fmt.Sprintf("/api/v1/tasks/%d", taskID), nil)
	if err != nil {
		return nil, fmt.Errorf("vikunja fetch task failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("vikunja task returned %d: %s", resp.StatusCode, string(body))
	}
	var raw vikunjaAPITaskWithLabels
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, fmt.Errorf("decode vikunja task: %w", err)
	}
	task := apiTaskToTask(raw)
	return &task, nil
}

type vikunjaProject struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

func (s *VikunjaService) fetchTasks(ctx context.Context, baseURL, apiKey string) ([]VikunjaTask, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/v1/tasks?per_page=50", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("vikunja fetch failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("vikunja returned %d: %s", resp.StatusCode, string(body))
	}

	var apiTasks []vikunjaAPITask
	if err := json.NewDecoder(resp.Body).Decode(&apiTasks); err != nil {
		return nil, fmt.Errorf("decode vikunja tasks: %w", err)
	}

	tasks := make([]VikunjaTask, 0, len(apiTasks))
	for _, t := range apiTasks {
		task := VikunjaTask{
			ID:          t.ID,
			Title:       t.Title,
			Description: t.Description,
			Done:        t.Done,
			Priority:    t.Priority,
			ProjectID:   t.ProjectID,
			BucketID:    t.BucketID,
			CreatedAt:   t.CreatedAt,
		}
		if t.DueDate != "" && t.DueDate != "0001-01-01T00:00:00Z" {
			task.DueDate = t.DueDate
		}
		tasks = append(tasks, task)
	}
	return tasks, nil
}

func (s *VikunjaService) fetchProjects(ctx context.Context, baseURL, apiKey string) ([]vikunjaProject, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/v1/projects", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)

	resp, err := s.client.Do(req)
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

type CreateTaskParams struct {
	StartDate   string
	ProjectID   int64
	Title       string
	DueDate     string
	RepeatAfter int64
	RepeatMode  int
	Labels      []string
}

func (s *VikunjaService) CreateTask(ctx context.Context, params CreateTaskParams) (int64, error) {
	labels := make([]map[string]string, len(params.Labels))
	for i, l := range params.Labels {
		labels[i] = map[string]string{"title": l}
	}

	body := map[string]any{
		"title":        params.Title,
		"repeat_after": params.RepeatAfter,
		"labels":       labels,
	}
	if params.StartDate != "" {
		body["start_date"] = params.StartDate
	}
	if params.DueDate != "" {
		body["due_date"] = params.DueDate
	}
	if params.RepeatMode != 0 {
		body["repeat_mode"] = params.RepeatMode
	}

	resp, err := s.doRequest(ctx, http.MethodPut, fmt.Sprintf("/api/v1/projects/%d/tasks", params.ProjectID), body)
	if err != nil {
		return 0, fmt.Errorf("vikunja create task failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusCreated {
		respBody, _ := io.ReadAll(resp.Body)
		return 0, fmt.Errorf("vikunja create task returned %d: %s", resp.StatusCode, string(respBody))
	}

	var result struct {
		ID int64 `json:"id"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&result); err != nil {
		return 0, fmt.Errorf("decode vikunja task response: %w", err)
	}
	return result.ID, nil
}

func (s *VikunjaService) DeleteTask(ctx context.Context, taskID int64) error {
	resp, err := s.doRequest(ctx, http.MethodDelete, fmt.Sprintf("/api/v1/tasks/%d", taskID), nil)
	if err != nil {
		return fmt.Errorf("vikunja delete task failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusNoContent {
		respBody, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("vikunja delete task returned %d: %s", resp.StatusCode, string(respBody))
	}
	return nil
}

type CompletedTask struct {
	ID        int64    `json:"id"`
	Title     string   `json:"title"`
	DoneAt    string   `json:"doneAt"`
	DueDate   string   `json:"dueDate,omitempty"`
	ProjectID int64    `json:"projectId"`
	Labels    []string `json:"labels"`
}

func (s *VikunjaService) GetCompletedTasks(ctx context.Context, projectID int64) ([]CompletedTask, error) {
	resp, err := s.doRequest(ctx, http.MethodGet, fmt.Sprintf("/api/v1/projects/%d/tasks?filter_done=true&per_page=200", projectID), nil)
	if err != nil {
		return nil, fmt.Errorf("vikunja fetch completed tasks failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("vikunja completed tasks returned %d: %s", resp.StatusCode, string(respBody))
	}

	var apiTasks []struct {
		ID        int64  `json:"id"`
		Title     string `json:"title"`
		Done      bool   `json:"done"`
		DoneAt    string `json:"done_at"`
		DueDate   string `json:"due_date"`
		ProjectID int64  `json:"project_id"`
		Labels    []struct {
			Title string `json:"title"`
		} `json:"labels"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&apiTasks); err != nil {
		return nil, fmt.Errorf("decode vikunja completed tasks: %w", err)
	}

	var tasks []CompletedTask
	for _, t := range apiTasks {
		if !t.Done {
			continue
		}
		ct := CompletedTask{
			ID:        t.ID,
			Title:     t.Title,
			DoneAt:    t.DoneAt,
			DueDate:   t.DueDate,
			ProjectID: t.ProjectID,
		}
		if ct.DueDate == "0001-01-01T00:00:00Z" {
			ct.DueDate = ""
		}
		for _, l := range t.Labels {
			ct.Labels = append(ct.Labels, l.Title)
		}
		tasks = append(tasks, ct)
	}
	return tasks, nil
}

type ChoreTaskUpdate struct {
	Title       string
	RepeatAfter int64 // Negative preserves the existing repeat rule.
	DueDate     string
	Reopen      bool
}

func (s *VikunjaService) UpdateChoreTask(ctx context.Context, taskID int64, update ChoreTaskUpdate) (VikunjaTask, error) {
	body := map[string]any{"title": update.Title}
	if update.RepeatAfter >= 0 {
		body["repeat_after"] = update.RepeatAfter
		body["repeat_mode"] = 0
	}
	if update.DueDate != "" {
		body["due_date"] = update.DueDate
	}
	if update.Reopen {
		body["done"] = false
	}
	resp, err := s.doRequest(ctx, http.MethodPost, fmt.Sprintf("/api/v1/tasks/%d", taskID), body)
	if err != nil {
		return VikunjaTask{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return VikunjaTask{}, fmt.Errorf("Vikunja returned %d while updating the chore", resp.StatusCode)
	}
	var updated vikunjaAPITaskWithLabels
	if err := json.NewDecoder(resp.Body).Decode(&updated); err != nil {
		return VikunjaTask{}, fmt.Errorf("decode updated Vikunja chore: %w", err)
	}
	task := apiTaskToTask(updated)
	if update.RepeatAfter >= 0 && (task.RepeatAfter != update.RepeatAfter || task.RepeatMode != 0) || update.Reopen && task.Done {
		return VikunjaTask{}, fmt.Errorf("Vikunja did not apply the requested chore schedule")
	}
	return task, nil
}

func (s *VikunjaService) SetTaskDone(ctx context.Context, task VikunjaTask, done bool, schedule TaskSchedule) (VikunjaTask, error) {
	body := map[string]any{
		"done": done, "repeat_after": task.RepeatAfter, "repeat_mode": task.RepeatMode,
		"start_date": vikunjaDateOrZero(schedule.Start), "due_date": vikunjaDateOrZero(schedule.Due),
		"end_date": vikunjaDateOrZero(schedule.End),
	}
	if len(schedule.Reminders) > 0 {
		body["reminders"] = schedule.Reminders
	}
	resp, err := s.doRequest(ctx, http.MethodPost, fmt.Sprintf("/api/v1/tasks/%d", task.ID), body)
	if err != nil {
		return VikunjaTask{}, fmt.Errorf("vikunja set task done failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return VikunjaTask{}, fmt.Errorf("vikunja set task done returned %d", resp.StatusCode)
	}
	var updated vikunjaAPITaskWithLabels
	if err := json.NewDecoder(resp.Body).Decode(&updated); err != nil {
		return VikunjaTask{}, fmt.Errorf("decode updated Vikunja task: %w", err)
	}
	return apiTaskToTask(updated), nil
}

func vikunjaDateOrZero(date string) string {
	if date == "" {
		return "0001-01-01T00:00:00Z"
	}
	return date
}

type vikunjaAPITaskWithLabels struct {
	vikunjaAPITask
	Labels []struct {
		Title string `json:"title"`
	} `json:"labels"`
}

func (s *VikunjaService) GetTasksForProject(ctx context.Context, projectID int64) ([]VikunjaTask, error) {
	tasks := []VikunjaTask{}
	for page := 1; ; page++ {
		batch, totalPages, err := s.getProjectTaskPage(ctx, projectID, page)
		if err != nil {
			return nil, err
		}
		for _, task := range batch {
			tasks = append(tasks, apiTaskToTask(task))
		}
		if page >= totalPages || len(batch) == 0 {
			return tasks, nil
		}
	}
}

func (s *VikunjaService) getProjectTaskPage(ctx context.Context, projectID int64, page int) ([]vikunjaAPITaskWithLabels, int, error) {
	path := fmt.Sprintf("/api/v1/projects/%d/tasks?per_page=200&page=%d", projectID, page)
	resp, err := s.doRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, 0, fmt.Errorf("vikunja fetch project tasks failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, 0, fmt.Errorf("vikunja project tasks returned %d: %s", resp.StatusCode, string(body))
	}

	var tasks []vikunjaAPITaskWithLabels
	if err := json.NewDecoder(resp.Body).Decode(&tasks); err != nil {
		return nil, 0, fmt.Errorf("decode vikunja project tasks: %w", err)
	}
	totalPages, _ := strconv.Atoi(resp.Header.Get("X-Pagination-Total-Pages"))
	return tasks, totalPages, nil
}

func (s *VikunjaService) GetTaskLabels(ctx context.Context, projectID int64) (map[int64][]string, error) {
	resp, err := s.doRequest(ctx, http.MethodGet, fmt.Sprintf("/api/v1/projects/%d/tasks?per_page=50", projectID), nil)
	if err != nil {
		return nil, fmt.Errorf("vikunja fetch project tasks failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		respBody, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("vikunja project tasks returned %d: %s", resp.StatusCode, string(respBody))
	}

	var apiTasks []vikunjaAPITaskWithLabels
	if err := json.NewDecoder(resp.Body).Decode(&apiTasks); err != nil {
		return nil, fmt.Errorf("decode vikunja project tasks: %w", err)
	}

	result := make(map[int64][]string, len(apiTasks))
	for _, t := range apiTasks {
		var labels []string
		for _, l := range t.Labels {
			labels = append(labels, l.Title)
		}
		result[t.ID] = labels
	}
	return result, nil
}
