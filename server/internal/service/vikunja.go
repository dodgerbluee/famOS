package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

// VikunjaService reads and changes chores and tasks. They live in Vikunja when it
// is connected and in this app's own database otherwise.
type VikunjaService struct {
	db     *db.DB
	local  *taskStore
	client *http.Client
	tasks  *projectCache
	status *TTLCache[*VikunjaStatus]

	mu        sync.RWMutex
	cachedURL string
	cachedKey string
}

func NewVikunjaService(database *db.DB, location *time.Location) *VikunjaService {
	if location == nil {
		location = time.UTC
	}
	return &VikunjaService{
		db:     database,
		local:  &taskStore{db: database, loc: location},
		client: &http.Client{Timeout: 8 * time.Second},
		tasks:  newProjectCache(15 * time.Second),
		status: NewTTLCache[*VikunjaStatus](15 * time.Second),
	}
}

func (s *VikunjaService) InvalidateConfig() {
	s.mu.Lock()
	s.cachedURL = ""
	s.cachedKey = ""
	s.mu.Unlock()
	s.forgetTasks()
}

func (s *VikunjaService) forgetTasks() {
	s.tasks.clear()
	s.status.Clear()
}

type VikunjaTask struct {
	StartDate   string          `json:"startDate,omitempty"`
	ID          int64           `json:"id"`
	Title       string          `json:"title"`
	Description string          `json:"description,omitempty"`
	Done        bool            `json:"done"`
	DoneAt      string          `json:"-"`
	DoneOn      string          `json:"doneOn,omitempty"` // The day it was finished, set for the Tasks page.
	Recurring   bool            `json:"recurring,omitempty"`
	RepeatAfter int64           `json:"-"`
	Repeat      string          `json:"repeat"`
	RepeatMode  int             `json:"-"`
	Weekdays    string          `json:"-"` // Of a daily chore; empty is every day.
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
	s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'vikunja_api_key'`).Scan(s.db.Secret(&rawKey))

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

// Configured reports whether a Vikunja server is connected.
func (s *VikunjaService) Configured() bool {
	_, _, err := s.configOrErr()
	return err == nil
}

// KeptHere reports whether a list lives in this app rather than in Vikunja.
func (s *VikunjaService) KeptHere(projectID int64) bool { return isLocalTaskID(projectID) }

func (s *VikunjaService) doRequest(ctx context.Context, method, path string, body any) (*http.Response, error) {
	var encoded []byte
	if body != nil {
		var err error
		if encoded, err = json.Marshal(body); err != nil {
			return nil, err
		}
	}

	baseURL, apiKey, err := s.configOrErr()
	id := taskPathID(path)
	if isLocalTaskID(id) || (err != nil && id == 0) {
		if method != http.MethodGet {
			s.forgetTasks()
			defer s.forgetTasks()
		}
		return s.local.do(ctx, method, path, encoded)
	}
	if err != nil {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, method, baseURL+path, bytes.NewReader(encoded))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	if method == http.MethodGet {
		return s.client.Do(req)
	}
	// Forget on both sides of a write: a read that overlaps it may hold either version.
	s.forgetTasks()
	resp, err := s.client.Do(req)
	s.forgetTasks()
	return resp, err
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

// GetTasks summarizes open household tasks. The result is shared, so callers
// must not change it.
func (s *VikunjaService) GetTasks(ctx context.Context) (*VikunjaStatus, error) {
	if status, ok := s.status.Get(); ok {
		return status, nil
	}
	status, err := s.fetchStatus(ctx)
	if err == nil {
		s.status.Set(status)
	}
	return status, err
}

func (s *VikunjaService) fetchStatus(ctx context.Context) (*VikunjaStatus, error) {
	tasks, err := s.fetchTasks(ctx)
	if err != nil {
		return nil, err
	}

	projects, _ := s.fetchProjects(ctx)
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
		Repeat:      repeatName(TaskRepeat{After: t.RepeatAfter, Mode: t.RepeatMode}),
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
	tasks, err := s.withWeekdays(ctx, []VikunjaTask{apiTaskToTask(raw)})
	if err != nil {
		return nil, err
	}
	return &tasks[0], nil
}

type vikunjaProject struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
}

// fetchPages reads a list to its end. Servers cap a page (often at 50 items),
// whatever size is asked for. more may stop early; nil reads everything.
func fetchPages[T any](ctx context.Context, s *VikunjaService, path string, more func([]T) bool) ([]T, error) {
	var all []T
	for page := 1; ; page++ {
		batch, totalPages, err := fetchPage[T](ctx, s, fmt.Sprintf("%s&page=%d", path, page))
		if err != nil {
			return nil, err
		}
		all = append(all, batch...)
		if page >= totalPages || len(batch) == 0 || (more != nil && !more(batch)) {
			return all, nil
		}
	}
}

func fetchPage[T any](ctx context.Context, s *VikunjaService, path string) ([]T, int, error) {
	resp, err := s.doRequest(ctx, http.MethodGet, path, nil)
	if err != nil {
		return nil, 0, fmt.Errorf("vikunja fetch tasks failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<10))
		return nil, 0, fmt.Errorf("vikunja tasks returned %d: %s", resp.StatusCode, string(body))
	}
	var batch []T
	if err := json.NewDecoder(resp.Body).Decode(&batch); err != nil {
		return nil, 0, fmt.Errorf("decode vikunja tasks: %w", err)
	}
	totalPages, _ := strconv.Atoi(resp.Header.Get("X-Pagination-Total-Pages"))
	return batch, totalPages, nil
}

func (s *VikunjaService) fetchTasks(ctx context.Context) ([]VikunjaTask, error) {
	apiTasks, err := fetchPages[vikunjaAPITask](ctx, s, "/api/v1/tasks?per_page=200", nil)
	if err != nil {
		return nil, err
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

type CompletedTask struct {
	ID        int64    `json:"id"`
	Title     string   `json:"title"`
	DoneAt    string   `json:"doneAt"`
	DueDate   string   `json:"dueDate,omitempty"`
	ProjectID int64    `json:"projectId"`
	Labels    []string `json:"labels"`
}

// completedHistory covers the longest history any page shows (84 days).
const completedHistory = 100 * 24 * time.Hour

func (s *VikunjaService) GetCompletedTasks(ctx context.Context, projectID int64) ([]CompletedTask, error) {
	type completedTask struct {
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
	oldest := time.Now().Add(-completedHistory)
	path := fmt.Sprintf("/api/v1/projects/%d/tasks?filter_done=true&sort_by=done_at&order_by=desc&per_page=200", projectID)
	apiTasks, err := fetchPages(ctx, s, path, func(batch []completedTask) bool {
		last := batch[len(batch)-1]
		doneAt, err := time.Parse(time.RFC3339, last.DoneAt)
		return !last.Done || err != nil || doneAt.After(oldest)
	})
	if err != nil {
		return nil, fmt.Errorf("completed tasks: %w", err)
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

type vikunjaAPITaskWithLabels struct {
	vikunjaAPITask
	Labels []struct {
		Title string `json:"title"`
	} `json:"labels"`
}

func (s *VikunjaService) GetTasksForProject(ctx context.Context, projectID int64) ([]VikunjaTask, error) {
	tasks, err := s.tasks.get(ctx, projectID, func(ctx context.Context) ([]VikunjaTask, error) {
		return s.fetchProjectTasks(ctx, projectID)
	})
	if err != nil {
		return nil, err
	}
	return s.withWeekdays(ctx, tasks)
}

// withWeekdays adds the days a chore was given in Horizon. Vikunja only knows
// that it repeats daily.
func (s *VikunjaService) withWeekdays(ctx context.Context, tasks []VikunjaTask) ([]VikunjaTask, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT link.vikunja_task_id, chore.weekdays FROM chore_templates chore
		JOIN chore_template_tasks link ON link.template_id = chore.id WHERE chore.weekdays != ''`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	days := map[int64]string{}
	for rows.Next() {
		var id int64
		var weekdays string
		if err := rows.Scan(&id, &weekdays); err != nil {
			return nil, err
		}
		days[id] = weekdays
	}
	if len(days) > 0 {
		tasks = slices.Clone(tasks) // The list is shared.
		for i := range tasks {
			tasks[i].Weekdays = days[tasks[i].ID]
		}
	}
	return tasks, rows.Err()
}

func (s *VikunjaService) fetchProjectTasks(ctx context.Context, projectID int64) ([]VikunjaTask, error) {
	batch, err := fetchPages[vikunjaAPITaskWithLabels](ctx, s, fmt.Sprintf("/api/v1/projects/%d/tasks?per_page=200", projectID), nil)
	if err != nil {
		return nil, err
	}
	tasks := make([]VikunjaTask, 0, len(batch))
	for _, task := range batch {
		tasks = append(tasks, apiTaskToTask(task))
	}
	return tasks, nil
}
