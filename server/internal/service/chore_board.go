package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"time"
)

func (s *ChoreTemplateService) ListTemplates() ([]ChoreTemplate, error) {
	return s.listTemplates("", false)
}

func (s *ChoreTemplateService) listTemplates(familyID string, includeArchived bool) ([]ChoreTemplate, error) {
	rows, err := s.db.Query(`
		SELECT id, title, icon, recurrence, weekdays, reward_amount, is_shared, assigned_members, vikunja_label, active, created_at
		FROM chore_templates
		WHERE (? OR active = TRUE) AND (? = '' OR EXISTS (
			SELECT 1 FROM json_each(assigned_members) assigned
			JOIN family_members member ON member.id = assigned.value
			WHERE member.family_id = ?
		))
		ORDER BY created_at
	`, includeArchived, familyID, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var templates []ChoreTemplate
	for rows.Next() {
		var t ChoreTemplate
		var membersJSON string
		if err := rows.Scan(&t.ID, &t.Title, &t.Icon, &t.Recurrence, &t.Weekdays, &t.RewardAmount, &t.IsShared, &membersJSON, &t.VikunjaLabel, &t.Active, &t.CreatedAt); err != nil {
			return nil, err
		}
		json.Unmarshal([]byte(membersJSON), &t.AssignedMembers)
		if t.AssignedMembers == nil {
			t.AssignedMembers = []string{}
		}
		templates = append(templates, t)
	}
	if templates == nil {
		templates = []ChoreTemplate{}
	}
	return templates, rows.Err()
}

func (s *ChoreTemplateService) templateTaskLinks() (map[string]map[string]int64, error) {
	rows, err := s.db.Query(`SELECT template_id, member_id, vikunja_task_id FROM chore_template_tasks`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := map[string]map[string]int64{}
	for rows.Next() {
		var templateID, memberID string
		var taskID int64
		if err := rows.Scan(&templateID, &memberID, &taskID); err != nil {
			return nil, err
		}
		if links[templateID] == nil {
			links[templateID] = map[string]int64{}
		}
		links[templateID][memberID] = taskID
	}
	return links, rows.Err()
}

func (s *ChoreTemplateService) ListTemplatesWithStatus(ctx context.Context) ([]ChoreTemplateWithStatus, error) {
	return s.ListTemplatesForDay(ctx, time.Time{})
}

func (s *ChoreTemplateService) ParseDay(value string) (time.Time, error) {
	return time.ParseInLocation(time.DateOnly, value, s.loc)
}

func (s *ChoreTemplateService) ListTemplatesForDay(ctx context.Context, day time.Time) ([]ChoreTemplateWithStatus, error) {
	templates, err := s.ListTemplates()
	if err != nil {
		return nil, err
	}

	links, err := s.templateTaskLinks()
	if err != nil {
		return nil, err
	}
	linkedIDs := map[int64]bool{}
	for _, members := range links {
		for _, taskID := range members {
			linkedIDs[taskID] = true
		}
	}

	memberProjects := make(map[string]int64)
	projectTasks := make(map[int64][]VikunjaTask)
	now := s.now().In(s.loc)
	if day.IsZero() {
		day = now
	}
	day = day.In(s.loc)
	dayKey := day.Format(time.DateOnly)
	today := now.Format(time.DateOnly)
	preview := dayKey != today
	history := map[string]map[int64]bool{}
	if dayKey < today {
		rows, err := s.db.QueryContext(ctx, `SELECT member_id, task_id FROM chore_occurrence_completions WHERE date_key = ?`, dayKey)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var memberID string
			var taskID int64
			if err := rows.Scan(&memberID, &taskID); err != nil {
				return nil, err
			}
			if history[memberID] == nil {
				history[memberID] = map[int64]bool{}
			}
			history[memberID][taskID] = true
		}
		if err := rows.Err(); err != nil {
			return nil, err
		}
	}
	completions := make(map[string]map[int64]RecurringCompletion)
	status := func(memberID string, task VikunjaTask) (bool, bool, error) {
		if history[memberID][task.ID] {
			return true, true, nil
		}
		if !task.Recurring {
			if preview {
				return taskDueOn(task, day), dayKey < today && task.Done, nil
			}
			return taskVisibleOnChores(task, now, s.loc) && !finishedBefore(task, today, s.loc), task.Done, nil
		}
		if completions[memberID] == nil {
			saved, err := ListRecurringCompletions(s.db, memberID, task.ProjectID)
			if err != nil {
				return false, false, err
			}
			completions[memberID] = saved
		}
		if completion, ok := completions[memberID][task.ID]; ok {
			if completion.DateKey == dayKey && completion.StillCurrent(task, dayKey) {
				return true, true, nil
			}
			effective := completion.ChoreSchedule(task, s.loc)
			late := completion.DateKey < dayKey && weeklyChore(task) ||
				now.Hour() < 3 && completion.DateKey == now.AddDate(0, 0, -1).Format(time.DateOnly)
			if !preview && late &&
				ChoreDayKey(effective, now) == "" && completion.StillCurrent(task, dayKey) {
				// Ticked today for an earlier day, so it stays in view to be
				// taken back. What was finished yesterday is over.
				ticked, err := s.justTicked(ctx, memberID, task.ID, completion.DateKey, now)
				return ticked, ticked, err
			}
			task = effective
		}
		if preview {
			if created, err := time.Parse(time.RFC3339, task.CreatedAt); err == nil && dayKey < created.In(s.loc).Format(time.DateOnly) {
				return false, false, nil
			}
			return taskDueOn(task, day) || (dayKey < today && taskPreviouslyDueOn(task, day)), dayKey < today && task.Done, nil
		}
		return ChoreDayKey(task, now) != "", task.Done, nil
	}

	var result []ChoreTemplateWithStatus
	for _, tmpl := range templates {
		tws := ChoreTemplateWithStatus{
			ChoreTemplate:     tmpl,
			ConfiguredMembers: tmpl.AssignedMembers,
			Tasks:             []MemberTaskStatus{},
		}
		activeMembers := []string{}

		for _, memberID := range tmpl.AssignedMembers {
			if _, ok := memberProjects[memberID]; !ok {
				var pid int64
				err := s.db.QueryRowContext(ctx, `SELECT COALESCE(vikunja_project_id, 0) FROM family_members WHERE id = ? AND chores_enabled = TRUE`, memberID).Scan(&pid)
				if err != nil && err != sql.ErrNoRows {
					return nil, err
				}
				memberProjects[memberID] = pid
			}
			projectID := memberProjects[memberID]
			if projectID == 0 {
				continue
			}

			tasks, err := s.loadProjectTasks(ctx, projectTasks, projectID)
			if err != nil {
				return nil, err
			}
			linkedID := links[tmpl.ID][memberID]
			linkedTaskPresent := linkedID != 0 && slices.ContainsFunc(tasks, func(task VikunjaTask) bool {
				return task.ID == linkedID
			})
			for _, task := range tasks {
				if task.ID != linkedID && (linkedTaskPresent || !taskMatchesTemplate(task, tmpl.ID, tmpl.VikunjaLabel)) {
					continue
				}
				visible, done, err := status(memberID, task)
				if err != nil {
					return nil, err
				}
				if visible {
					label := choreScheduleLabel(task)
					if len(tws.Tasks) == 0 {
						tws.ScheduleLabel = label
					} else if tws.ScheduleLabel != label {
						tws.ScheduleLabel = "Varies by kid"
					}
					tws.Tasks = append(tws.Tasks, MemberTaskStatus{
						MemberID:      memberID,
						VikunjaTaskID: task.ID,
						Done:          done,
					})
					activeMembers = append(activeMembers, memberID)
					break
				}
			}
		}

		if len(tws.Tasks) > 0 {
			tws.AssignedMembers = activeMembers
			tws.IsShared = len(activeMembers) > 1
			result = append(result, tws)
		}
	}

	adHoc, err := s.adHocKidTasks(ctx, projectTasks, templates, linkedIDs, status)
	if err != nil {
		return nil, err
	}
	result = append(result, adHoc...)

	if result == nil {
		result = []ChoreTemplateWithStatus{}
	}
	return result, nil
}

func (s *ChoreTemplateService) loadProjectTasks(ctx context.Context, cache map[int64][]VikunjaTask, projectID int64) ([]VikunjaTask, error) {
	if projectID == 0 {
		return nil, nil
	}
	if tasks, ok := cache[projectID]; ok {
		return tasks, nil
	}
	tasks, err := s.vikunja.GetTasksForProject(ctx, projectID)
	if err != nil {
		return nil, fmt.Errorf("load chores for Vikunja project %d: %w", projectID, err)
	}
	cache[projectID] = tasks
	return tasks, nil
}

// finishedBefore is true for a one-time chore that was finished before today,
// unless today is the day it was meant for.
func finishedBefore(task VikunjaTask, today string, loc *time.Location) bool {
	doneAt, err := time.Parse(time.RFC3339, task.DoneAt)
	if !task.Done || err != nil || doneAt.Year() <= 1 || doneAt.In(loc).Format(time.DateOnly) >= today {
		return false
	}
	due, err := time.Parse(time.RFC3339, task.DueDate)
	return err != nil || due.In(loc).Format(time.DateOnly) != today
}

// justTicked says whether the chore of an earlier day was checked off today. A
// tick before 3 AM still belongs to the evening before, so it only stays for a few
// minutes, in case it was a slip.
func (s *ChoreTemplateService) justTicked(ctx context.Context, memberID string, taskID int64, dateKey string, now time.Time) (bool, error) {
	var completedAt string
	err := s.db.QueryRowContext(ctx, `SELECT completed_at FROM chore_occurrence_completions
		WHERE member_id = ? AND task_id = ? AND date_key = ?`, memberID, taskID, dateKey).Scan(&completedAt)
	if err == sql.ErrNoRows {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	at, err := time.Parse(time.RFC3339, completedAt)
	if err != nil {
		return false, nil
	}
	at = at.In(s.loc)
	return now.Sub(at) < 10*time.Minute || at.Hour() >= 3 && at.Format(time.DateOnly) == now.Format(time.DateOnly), nil
}
