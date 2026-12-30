package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
)

// BadChore is a problem with what someone filled in, in words they can act on.
type BadChore string

func (e BadChore) Error() string { return string(e) }

// UpdateTemplate changes a chore and the task of every kid who has it. The tasks
// may be on another server, so no transaction can cover both. The chore itself
// is saved last, and every step can be done again: saving once more finishes a
// change that stopped halfway.
func (s *ChoreTemplateService) UpdateTemplate(ctx context.Context, id, familyID string, req CreateTemplateRequest) (*ChoreTemplate, error) {
	s.editMu.Lock()
	defer s.editMu.Unlock()

	var label, createdAt, previousMembers, previousRecurrence string
	readTemplate := func() error {
		return s.db.QueryRowContext(ctx, `
			SELECT vikunja_label, created_at, assigned_members, recurrence
			FROM chore_templates WHERE id = ? AND active = TRUE`, id).
			Scan(&label, &createdAt, &previousMembers, &previousRecurrence)
	}
	err := readTemplate()
	if err == sql.ErrNoRows && strings.HasPrefix(id, "vikunja:") {
		err = s.adoptImportedChore(ctx, id, familyID)
		if err == nil {
			err = readTemplate()
		}
	}
	if err != nil {
		return nil, err
	}

	var previous []string
	if err := json.Unmarshal([]byte(previousMembers), &previous); err != nil {
		return nil, err
	}
	if req.Recurrence == "" {
		req.Recurrence = "daily"
	}
	req.AssignedMembers = withoutRepeats(req.AssignedMembers)
	isShared := len(req.AssignedMembers) > 1

	assigned := make(map[string]bool, len(req.AssignedMembers))
	for _, memberID := range req.AssignedMembers {
		assigned[memberID] = true
	}
	projects := map[string]int64{}
	owned := false
	for _, memberID := range append(append([]string(nil), req.AssignedMembers...), previous...) {
		if _, exists := projects[memberID]; exists {
			continue
		}
		var projectID int64
		var choresEnabled bool
		err := s.db.QueryRowContext(ctx, `SELECT COALESCE(vikunja_project_id, 0), chores_enabled
			FROM family_members WHERE id = ? AND family_id = ? AND role = 'kid'`, memberID, familyID).Scan(&projectID, &choresEnabled)
		if err == sql.ErrNoRows && !assigned[memberID] {
			// A former member can have been removed since the chore was assigned.
			var belongsToAnotherFamily bool
			if checkErr := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM family_members WHERE id = ? AND family_id <> ?)`, memberID, familyID).Scan(&belongsToAnotherFamily); checkErr != nil {
				return nil, checkErr
			}
			if belongsToAnotherFamily {
				return nil, sql.ErrNoRows
			}
			continue
		}
		if err != nil {
			return nil, err
		}
		if assigned[memberID] && !choresEnabled && !slices.Contains(previous, memberID) {
			return nil, BadChore("turn on chores for this kid first")
		}
		if projectID == 0 && assigned[memberID] {
			return nil, BadChore("one of these kids has no task list yet")
		}
		projects[memberID] = projectID
		for _, previousID := range previous {
			if previousID == memberID {
				owned = true
				break
			}
		}
	}
	if !owned {
		return nil, sql.ErrNoRows
	}

	repeatAfter := recurrenceToRepeatAfter(req.Recurrence)
	if repeatAfter < 0 {
		if previousRecurrence != "custom" || len(previous) != len(assigned) {
			return nil, BadChore("choose how often this repeats before you change who does it")
		}
		for _, previousID := range previous {
			if !assigned[previousID] {
				return nil, BadChore("choose how often this repeats before you change who does it")
			}
		}
	}
	links, err := s.templateTaskLinks()
	if err != nil {
		return nil, err
	}
	now := time.Now().In(s.loc)
	dueDate := s.dueOn(req.FirstDay, now)
	labels := []string{label}
	if isShared {
		labels = append(labels, "shared")
	}
	for memberID, projectID := range projects {
		if !assigned[memberID] {
			continue
		}
		tasks, err := s.vikunja.GetTasksForProject(ctx, projectID)
		if err != nil {
			return nil, err
		}
		var found bool
		for _, task := range tasks {
			if task.ID != links[id][memberID] && !taskMatchesTemplate(task, id, label) {
				continue
			}
			found = true
			if err := s.syncChoreTask(ctx, memberID, task, req, previousRecurrence, now); err != nil {
				return nil, err
			}
		}
		if !found {
			if repeatAfter < 0 {
				return nil, BadChore("the task behind this chore is gone, so choose how often it repeats")
			}
			taskID, err := s.vikunja.CreateTask(ctx, CreateTaskParams{ProjectID: projectID, Title: req.Title, RepeatAfter: repeatAfter, DueDate: dueDate, Labels: labels})
			if err != nil {
				return nil, err
			}
			if _, err := s.db.ExecContext(ctx, `INSERT INTO chore_template_tasks (template_id, member_id, vikunja_task_id)
				VALUES (?, ?, ?) ON CONFLICT(template_id, member_id) DO UPDATE SET vikunja_task_id = excluded.vikunja_task_id`,
				id, memberID, taskID); err != nil {
				_ = s.vikunja.DeleteTask(context.WithoutCancel(ctx), taskID)
				return nil, err
			}
		}
	}
	for memberID, projectID := range projects {
		if assigned[memberID] || projectID == 0 {
			continue
		}
		tasks, err := s.vikunja.GetTasksForProject(ctx, projectID)
		if err != nil {
			return nil, err
		}
		for _, task := range tasks {
			if (task.ID == links[id][memberID] || taskMatchesTemplate(task, id, label)) && !task.Done {
				if err := s.vikunja.DeleteTask(ctx, task.ID); err != nil {
					return nil, err
				}
			}
		}
	}

	membersJSON, err := json.Marshal(req.AssignedMembers)
	if err != nil {
		return nil, err
	}

	_, err = s.db.Exec(`
		UPDATE chore_templates SET title = ?, icon = ?, recurrence = ?, weekdays = ?, reward_amount = ?, is_shared = ?, assigned_members = ?
		WHERE id = ?
	`, req.Title, req.Icon, req.Recurrence, req.Weekdays, req.RewardAmount, isShared, string(membersJSON), id)
	if err != nil {
		return nil, fmt.Errorf("update chore template: %w", err)
	}

	return &ChoreTemplate{
		ID:              id,
		Title:           req.Title,
		Icon:            req.Icon,
		Recurrence:      req.Recurrence,
		Weekdays:        req.Weekdays,
		RewardAmount:    req.RewardAmount,
		IsShared:        isShared,
		AssignedMembers: req.AssignedMembers,
		VikunjaLabel:    label,
		Active:          true,
		CreatedAt:       createdAt,
	}, nil
}
