package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

func taskMatchesTemplate(task VikunjaTask, id, label string) bool {
	return taskHasLabel(task, label) || id == fmt.Sprintf("vikunja:%d", task.ID)
}

func choreScheduleMismatch(task VikunjaTask, recurrence string) bool {
	repeatAfter := recurrenceToRepeatAfter(recurrence)
	return repeatAfter >= 0 && (task.RepeatAfter != repeatAfter || task.RepeatMode != 0 || (repeatAfter > 0 && task.Done))
}

func importedRecurrence(task VikunjaTask) string {
	task = NormalizeChoreRepeat(task)
	if task.RepeatMode == VikunjaMonthlyRepeatMode || (task.RepeatMode == vikunjaRepeatFromCompletion && task.RepeatAfter > 0) {
		return "custom"
	}
	switch task.RepeatAfter {
	case 86400:
		return "daily"
	case 604800:
		return "weekly"
	default:
		if task.Recurring {
			return "custom"
		}
		return "once"
	}
}

// choreScheduleLabel describes the live Vikunja schedule without changing
// the recurrence value used when editing a chore.
func choreScheduleLabel(task VikunjaTask) string {
	task = NormalizeChoreRepeat(task)
	if task.RepeatMode == VikunjaMonthlyRepeatMode {
		return "Monthly"
	}
	if task.RepeatAfter <= 0 {
		return "One-time"
	}
	if task.RepeatMode != vikunjaRepeatFromCompletion {
		switch task.RepeatAfter {
		case 86400:
			if task.Weekdays != "" {
				return weekdaysLabel(task.Weekdays)
			}
			return "Daily"
		case 604800:
			return "Weekly"
		}
	}
	remaining := task.RepeatAfter
	var parts []string
	for _, unit := range []struct {
		seconds int64
		name    string
	}{
		{604800, "week"}, {86400, "day"}, {3600, "hour"}, {60, "minute"}, {1, "second"},
	} {
		count := remaining / unit.seconds
		if count == 0 {
			continue
		}
		name := unit.name
		if count > 1 {
			name += "s"
		}
		parts = append(parts, fmt.Sprintf("%d %s", count, name))
		remaining %= unit.seconds
	}
	label := "Every " + strings.Join(parts, " ")
	if task.RepeatMode == vikunjaRepeatFromCompletion {
		label += " after completion"
	}
	return label
}

func (s *ChoreTemplateService) adHocKidTasks(ctx context.Context, projectTasks map[int64][]VikunjaTask, templates []ChoreTemplate, linkedIDs map[int64]bool, status func(string, VikunjaTask) (bool, bool, error)) ([]ChoreTemplateWithStatus, error) {
	rows, err := s.db.Query(`
		SELECT id, COALESCE(vikunja_project_id, 0)
		FROM family_members
		WHERE role = 'kid' AND chores_enabled = TRUE
	`)
	if err != nil {
		return nil, err
	}

	type kidProject struct {
		memberID  string
		projectID int64
	}
	var kids []kidProject
	for rows.Next() {
		var kp kidProject
		if err := rows.Scan(&kp.memberID, &kp.projectID); err != nil {
			rows.Close()
			return nil, err
		}
		kids = append(kids, kp)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}

	adopted := map[string]bool{}
	imports, err := s.db.Query(`SELECT id FROM chore_templates WHERE id LIKE 'vikunja:%'`)
	if err != nil {
		return nil, err
	}
	for imports.Next() {
		var id string
		if err := imports.Scan(&id); err != nil {
			imports.Close()
			return nil, err
		}
		adopted[id] = true
	}
	imports.Close()
	if err := imports.Err(); err != nil {
		return nil, err
	}
	var result []ChoreTemplateWithStatus
	for _, kid := range kids {
		tasks, err := s.loadProjectTasks(ctx, projectTasks, kid.projectID)
		if err != nil {
			return nil, err
		}
		for _, task := range tasks {
			id := fmt.Sprintf("vikunja:%d", task.ID)
			if linkedIDs[task.ID] || adopted[id] || !adHocChoreAllowed(task, kid.memberID, templates) {
				continue
			}
			visible, done, err := status(kid.memberID, task)
			if err != nil {
				return nil, err
			}
			if !visible {
				continue
			}
			result = append(result, ChoreTemplateWithStatus{
				ScheduleLabel: choreScheduleLabel(task),
				ChoreTemplate: ChoreTemplate{
					ID:              id,
					Recurrence:      importedRecurrence(task),
					Title:           task.Title,
					Icon:            "📋",
					AssignedMembers: []string{kid.memberID},
					Active:          true,
					CreatedAt:       task.CreatedAt,
					IsAdHoc:         true,
				},
				Tasks: []MemberTaskStatus{{
					MemberID:      kid.memberID,
					VikunjaTaskID: task.ID,
					Done:          done,
				}},
			})
		}
	}
	return result, nil
}

// Chores appear only when their due day arrives. A missed chore remains visible
// through the 3 AM grace period and then disappears because it can no longer be
// completed. Undated legacy chores stay visible for backward compatibility.
func taskVisibleOnChores(task VikunjaTask, now time.Time, loc *time.Location) bool {
	if task.DueDate == "" {
		return true
	}
	due, err := time.Parse(time.RFC3339, task.DueDate)
	if err != nil {
		return true
	}
	localDue := due.In(loc)
	dueDay := time.Date(localDue.Year(), localDue.Month(), localDue.Day(), 0, 0, 0, 0, loc)
	deadline := time.Date(localDue.Year(), localDue.Month(), localDue.Day()+1, 3, 0, 0, 0, loc)
	localNow := now.In(loc)
	return !localNow.Before(dueDay) && !localNow.After(deadline)
}

func taskHasLabel(task VikunjaTask, label string) bool {
	for _, l := range task.Labels {
		if l == label {
			return true
		}
	}
	return false
}

func taskHasTemplateLabel(task VikunjaTask) bool {
	for _, l := range task.Labels {
		if strings.HasPrefix(l, "template:") {
			return true
		}
	}
	return false
}

// A cloned task in another child's project can carry the original template label.
func adHocChoreAllowed(task VikunjaTask, memberID string, templates []ChoreTemplate) bool {
	if !taskHasTemplateLabel(task) {
		return true
	}
	if task.Done {
		return false
	}
	clone := false
	for _, template := range templates {
		if taskHasLabel(task, template.VikunjaLabel) {
			if slices.Contains(template.AssignedMembers, memberID) {
				return false
			}
			clone = true
		}
	}
	return clone
}

// Register the original Vikunja task as a managed chore the first time an
// adult edits it. Its original task ID and completion state stay intact.
func (s *ChoreTemplateService) adoptImportedChore(ctx context.Context, id, familyID string) error {
	rawID, ok := strings.CutPrefix(id, "vikunja:")
	if !ok {
		return sql.ErrNoRows
	}
	taskID, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || taskID <= 0 {
		return sql.ErrNoRows
	}
	task, err := s.vikunja.GetTask(ctx, taskID)
	if err != nil {
		return err
	}
	if task == nil || task.ProjectID <= 0 {
		return sql.ErrNoRows
	}
	var memberID string
	if err := s.db.QueryRowContext(ctx, `SELECT id FROM family_members
		WHERE family_id = ? AND role = 'kid' AND chores_enabled = TRUE AND vikunja_project_id = ?`, familyID, task.ProjectID).Scan(&memberID); err != nil {
		return err
	}
	templates, err := s.ListTemplates()
	if err != nil {
		return err
	}
	if !adHocChoreAllowed(*task, memberID, templates) {
		return sql.ErrNoRows
	}
	members, _ := json.Marshal([]string{memberID})
	_, err = s.db.ExecContext(ctx, `INSERT INTO chore_templates
		(id, title, icon, recurrence, assigned_members, vikunja_label)
		VALUES (?, ?, '📋', ?, ?, ?)`, id, task.Title, importedRecurrence(*task), string(members), "template:"+id)
	return err
}
