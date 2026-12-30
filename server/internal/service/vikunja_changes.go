package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
)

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

// TaskRepeat is how Vikunja describes a schedule.
type TaskRepeat struct {
	After int64
	Mode  int
}

var taskRepeats = map[string]TaskRepeat{
	"none": {}, "daily": {After: 86400}, "weekly": {After: 7 * 86400}, "biweekly": {After: 14 * 86400},
	"monthly": {Mode: VikunjaMonthlyRepeatMode},
}

func ParseTaskRepeat(name string) (TaskRepeat, error) {
	if name == "" {
		name = "none"
	}
	repeat, ok := taskRepeats[name]
	if !ok {
		return repeat, errors.New("choose how often this repeats")
	}
	return repeat, nil
}

// repeatName is what a person would choose for a schedule, or custom for one
// that was made in Vikunja.
func repeatName(repeat TaskRepeat) string {
	if repeat.Mode == VikunjaMonthlyRepeatMode {
		repeat.After = 0
	}
	for name, known := range taskRepeats {
		if repeat == known {
			return name
		}
	}
	return "custom"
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

// EditTask renames a task. A nil due date or repeat stays as it is and an empty date is removed.
func (s *VikunjaService) EditTask(ctx context.Context, taskID int64, title string, due *string, repeat *TaskRepeat) error {
	body := map[string]any{"title": title}
	if repeat != nil {
		body["repeat_after"], body["repeat_mode"] = repeat.After, repeat.Mode
	}
	if due != nil {
		body["due_date"] = vikunjaDateOrZero(*due)
	}
	resp, err := s.doRequest(ctx, http.MethodPost, fmt.Sprintf("/api/v1/tasks/%d", taskID), body)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Vikunja returned %d while editing the task", resp.StatusCode)
	}
	return nil
}

func vikunjaDateOrZero(date string) string {
	if date == "" {
		return "0001-01-01T00:00:00Z"
	}
	return date
}
