package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// LockTaskChanges serializes schedule repair with check-offs and template edits.
func (s *ChoreTemplateService) LockTaskChanges() func() {
	s.editMu.Lock()
	return s.editMu.Unlock
}

// ReconcileSchedules repairs drift on existing, identifiable Vikunja copies of
// active chores with a configured daily or weekly schedule.
func (s *ChoreTemplateService) ReconcileSchedules(ctx context.Context) (bool, error) {
	unlock := s.LockTaskChanges()
	defer unlock()
	templates, err := s.ListTemplates()
	if err != nil {
		return false, err
	}
	links, err := s.templateTaskLinks()
	if err != nil {
		return false, err
	}
	projects := map[string]int64{}
	tasksByProject := map[int64][]VikunjaTask{}
	projectErrors := map[int64]error{}
	now := time.Now().In(s.loc)
	var changed bool
	var failures error
	for _, tmpl := range templates {
		if tmpl.Recurrence != "daily" && tmpl.Recurrence != "weekly" {
			continue
		}
		for _, memberID := range tmpl.AssignedMembers {
			if err := ctx.Err(); err != nil {
				return changed, errors.Join(failures, err)
			}
			projectID, loaded := projects[memberID]
			if !loaded {
				err := s.db.QueryRowContext(ctx, `SELECT COALESCE(vikunja_project_id, 0) FROM family_members
					WHERE id = ? AND role = 'kid' AND chores_enabled = TRUE`, memberID).Scan(&projectID)
				if err != nil && err != sql.ErrNoRows {
					failures = errors.Join(failures, err)
				}
				projects[memberID] = projectID
			}
			if projectID == 0 || projectErrors[projectID] != nil {
				continue
			}
			tasks, err := s.loadProjectTasks(ctx, tasksByProject, projectID)
			if err != nil {
				projectErrors[projectID] = err
				failures = errors.Join(failures, err)
				continue
			}
			linkedID := links[tmpl.ID][memberID]
			var candidates []VikunjaTask
			for _, task := range tasks {
				if task.ID == linkedID || tmpl.ID == fmt.Sprintf("vikunja:%d", task.ID) {
					candidates = []VikunjaTask{task}
					break
				}
				if taskHasLabel(task, tmpl.VikunjaLabel) {
					candidates = append(candidates, task)
				}
			}
			if len(candidates) != 1 || !choreScheduleMismatch(candidates[0], tmpl.Recurrence) {
				continue
			}
			task := candidates[0]
			req := CreateTemplateRequest{Title: task.Title, Recurrence: tmpl.Recurrence}
			if err := s.syncChoreTask(ctx, memberID, task, req, tmpl.Recurrence, now); err != nil {
				failures = errors.Join(failures, err)
				continue
			}
			changed = true
		}
	}
	return changed, failures
}

func (s *ChoreTemplateService) syncChoreTask(ctx context.Context, memberID string, task VikunjaTask, req CreateTemplateRequest, previousRecurrence string, now time.Time) error {
	repeatAfter := recurrenceToRepeatAfter(req.Recurrence)
	update := ChoreTaskUpdate{Title: req.Title, RepeatAfter: -1}
	if choreScheduleMismatch(task, req.Recurrence) || (repeatAfter >= 0 && previousRecurrence != req.Recurrence) {
		update.RepeatAfter = repeatAfter
	}
	var checkedOffToday string
	if repeatAfter > 0 && task.Done {
		resume := now
		completedAt, doneErr := time.Parse(time.RFC3339, task.DoneAt)
		occurrence, dueErr := time.Parse(time.RFC3339, task.DueDate)
		if dueErr != nil && doneErr == nil && completedAt.Year() > 1 {
			occurrence, dueErr = completedAt, nil
		}
		if dueErr == nil {
			key := occurrence.In(s.loc).Format(time.DateOnly)
			stamp := ""
			if doneErr == nil && completedAt.Year() > 1 {
				stamp = task.DoneAt
			}
			if _, err := s.db.ExecContext(ctx, `INSERT OR IGNORE INTO chore_occurrence_completions
				(member_id, task_id, date_key, completed_at) VALUES (?, ?, ?, ?)`, memberID, task.ID, key, stamp); err != nil {
				return err
			}
			todayKey := now.Format(time.DateOnly)
			interval := repeatAfter / 86400
			scheduledDay, _ := time.Parse(time.DateOnly, key)
			today, _ := time.Parse(time.DateOnly, todayKey)
			daysSince := (today.Unix() - scheduledDay.Unix()) / 86400
			switch {
			case key == todayKey:
				checkedOffToday = key
				resume = now.AddDate(0, 0, int(interval))
			case daysSince > 0:
				resume = now.AddDate(0, 0, int((interval-daysSince%interval)%interval))
			}
		}
		update.Reopen = true
		update.DueDate = time.Date(resume.Year(), resume.Month(), resume.Day(), 23, 59, 59, 0, s.loc).Format(time.RFC3339)
	}
	if req.FirstDay != "" && repeatAfter >= 0 {
		update.DueDate = s.dueOn(req.FirstDay, now)
	}
	if task.Title != req.Title || update.RepeatAfter >= 0 || update.Reopen || update.DueDate != "" {
		updated, err := s.vikunja.UpdateChoreTask(ctx, task.ID, update)
		if err != nil {
			return fmt.Errorf("update Vikunja task %d: %w", task.ID, err)
		}
		if checkedOffToday != "" {
			task.RepeatAfter, task.RepeatMode = repeatAfter, 0
			completedAt, err := time.Parse(time.RFC3339, task.DoneAt)
			if err != nil || completedAt.Year() <= 1 {
				completedAt = now
			}
			if err := SaveRecurringCompletion(s.db, memberID, task, updated, checkedOffToday, checkedOffToday, completedAt.In(s.loc), true); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *ChoreTemplateService) DeleteTemplate(ctx context.Context, id, familyID string) error {
	s.editMu.Lock()
	defer s.editMu.Unlock()

	var exists bool
	if err := s.db.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM chore_templates WHERE id = ?)`, id).Scan(&exists); err != nil {
		return err
	}
	if !exists && strings.HasPrefix(id, "vikunja:") {
		if err := s.adoptImportedChore(ctx, id, familyID); err != nil {
			return err
		}
	}

	result, err := s.db.ExecContext(ctx, `UPDATE chore_templates SET active = FALSE
		WHERE id = ? AND EXISTS (
			SELECT 1 FROM json_each(chore_templates.assigned_members) assigned
			JOIN family_members member ON member.id = assigned.value
			WHERE member.family_id = ?
		)`, id, familyID)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return sql.ErrNoRows
	}
	return err
}

func (s *ChoreTemplateService) RemoveMemberFromTemplates(memberID string) error {
	rows, err := s.db.Query(`SELECT id, assigned_members FROM chore_templates WHERE active = TRUE AND assigned_members LIKE ?`, "%"+memberID+"%")
	if err != nil {
		return err
	}

	type tmplRow struct {
		id          string
		membersJSON string
	}
	var found []tmplRow
	for rows.Next() {
		var row tmplRow
		if rows.Scan(&row.id, &row.membersJSON) != nil {
			continue
		}
		found = append(found, row)
	}
	rows.Close()

	for _, row := range found {
		var members []string
		json.Unmarshal([]byte(row.membersJSON), &members)
		var updated []string
		for _, m := range members {
			if m != memberID {
				updated = append(updated, m)
			}
		}
		if len(updated) == 0 {
			s.db.Exec(`UPDATE chore_templates SET active = FALSE WHERE id = ?`, row.id)
		} else {
			newJSON, _ := json.Marshal(updated)
			isShared := len(updated) > 1
			s.db.Exec(`UPDATE chore_templates SET assigned_members = ?, is_shared = ? WHERE id = ?`, string(newJSON), isShared, row.id)
		}
	}
	return nil
}
