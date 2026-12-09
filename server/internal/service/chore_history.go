package service

import (
	"context"
	"database/sql"
	"fmt"
	"slices"
	"strings"
	"time"
)

type ChoreHistorySummary struct {
	ChoreTemplate
	ScheduleLabel string                   `json:"scheduleLabel,omitempty"`
	Assignments   []ChoreHistoryAssignment `json:"assignments"`
}

type ChoreHistoryAssignment struct {
	MemberID         string `json:"memberId"`
	MemberName       string `json:"memberName"`
	ProjectID        int64  `json:"projectId"`
	TaskID           int64  `json:"taskId"`
	Schedule         string `json:"schedule,omitempty"`
	NextDue          string `json:"nextDue,omitempty"`
	State            string `json:"state"`
	ScheduleMismatch bool   `json:"scheduleMismatch,omitempty"`
}

type ChoreHistoryEntry struct {
	Date        string `json:"date"`
	MemberID    string `json:"memberId"`
	MemberName  string `json:"memberName"`
	TaskID      int64  `json:"taskId"`
	Status      string `json:"status"`
	CompletedAt string `json:"completedAt,omitempty"`
}

type ChoreHistoryResult struct {
	Chores        []ChoreHistorySummary `json:"chores,omitempty"`
	Chore         *ChoreHistorySummary  `json:"chore,omitempty"`
	Entries       []ChoreHistoryEntry   `json:"entries"`
	PreviousEnd   string                `json:"previousEnd,omitempty"`
	FetchFailures []string              `json:"fetchFailures,omitempty"`
}

type choreHistoryMember struct {
	id, name  string
	projectID int64
	enabled   bool
}

type choreHistorySource struct {
	ChoreHistoryAssignment
	task VikunjaTask
}

func (s *ChoreTemplateService) historyMembers(ctx context.Context, familyID string) ([]choreHistoryMember, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, name, COALESCE(vikunja_project_id, 0), chores_enabled
		FROM family_members WHERE family_id = ? AND role = 'kid' ORDER BY sort_order, name`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var members []choreHistoryMember
	for rows.Next() {
		var m choreHistoryMember
		if err := rows.Scan(&m.id, &m.name, &m.projectID, &m.enabled); err != nil {
			return nil, err
		}
		members = append(members, m)
	}
	return members, rows.Err()
}

func (s *ChoreTemplateService) ChoreHistory(ctx context.Context, familyID, id string, end time.Time) (*ChoreHistoryResult, error) {
	if familyID == "" {
		return nil, sql.ErrNoRows
	}
	templates, err := s.listTemplates(familyID, true)
	if err != nil {
		return nil, err
	}
	links, err := s.templateTaskLinks()
	if err != nil {
		return nil, err
	}
	members, err := s.historyMembers(ctx, familyID)
	if err != nil {
		return nil, err
	}

	result := &ChoreHistoryResult{Entries: []ChoreHistoryEntry{}}
	summaries := map[string]*ChoreHistorySummary{}
	addSummary := func(tmpl ChoreTemplate, sources []choreHistorySource) {
		summary := summaries[tmpl.ID]
		if summary == nil {
			summary = &ChoreHistorySummary{ChoreTemplate: tmpl, Assignments: []ChoreHistoryAssignment{}}
			summaries[tmpl.ID] = summary
		}
		for _, source := range sources {
			summary.Assignments = append(summary.Assignments, source.ChoreHistoryAssignment)
			if summary.ScheduleLabel == "" {
				summary.ScheduleLabel = source.Schedule
			} else if source.Schedule != "" && source.Schedule != summary.ScheduleLabel {
				summary.ScheduleLabel = "Varies by kid"
			}
		}
	}
	for _, tmpl := range templates {
		if id == "" || tmpl.ID == id {
			addSummary(tmpl, nil)
		}
	}
	var selected []choreHistorySource
	claimed := map[int64]bool{}
	activeTemplates := slices.DeleteFunc(slices.Clone(templates), func(t ChoreTemplate) bool { return !t.Active })
	for _, member := range members {
		var tasks []VikunjaTask
		var fetchErr error
		if member.projectID != 0 {
			tasks, fetchErr = s.vikunja.GetTasksForProject(ctx, member.projectID)
			if fetchErr != nil {
				result.FetchFailures = append(result.FetchFailures, member.name)
			}
		}
		for _, tmpl := range templates {
			linkedID := links[tmpl.ID][member.id]
			if !slices.Contains(tmpl.AssignedMembers, member.id) && linkedID == 0 {
				continue
			}
			for _, task := range tasks {
				if task.ID == linkedID || taskMatchesTemplate(task, tmpl.ID, tmpl.VikunjaLabel) {
					claimed[task.ID] = true
				}
			}
		}
		memberSources := func(tmpl ChoreTemplate) []choreHistorySource {
			linkedID := links[tmpl.ID][member.id]
			assigned := slices.Contains(tmpl.AssignedMembers, member.id)
			if !assigned && linkedID == 0 {
				return nil
			}
			base := ChoreHistoryAssignment{MemberID: member.id, MemberName: member.name, ProjectID: member.projectID, TaskID: linkedID, State: "Missing task"}
			switch {
			case !assigned:
				base.State = "Former assignment"
			case !member.enabled:
				base.State = "Paused"
			case member.projectID == 0:
				base.State = "No Vikunja project"
			case fetchErr != nil:
				base.State = "Vikunja unavailable"
			}
			var sources []choreHistorySource
			linkedFound := false
			for _, task := range tasks {
				if task.ID != linkedID && !taskMatchesTemplate(task, tmpl.ID, tmpl.VikunjaLabel) {
					continue
				}
				source := historySource(base, task)
				source.ScheduleMismatch = tmpl.Active && assigned && choreScheduleMismatch(task, tmpl.Recurrence)
				if base.State == "Missing task" {
					source.State = "Linked"
				}
				sources = append(sources, source)
				linkedFound = linkedFound || task.ID == linkedID
			}
			if len(sources) == 0 || (linkedID != 0 && !linkedFound) {
				sources = append(sources, choreHistorySource{ChoreHistoryAssignment: base})
			}
			return sources
		}
		for i := range templates {
			tmpl := templates[i]
			if id != "" && id != tmpl.ID {
				continue
			}
			sources := memberSources(tmpl)
			if id != "" && !tmpl.Active && strings.HasPrefix(tmpl.ID, "vikunja:") {
				for index := range sources {
					if sources[index].TaskID != 0 {
						continue
					}
					var recordedTaskID int64
					err := s.db.QueryRowContext(ctx, `SELECT task_id FROM chore_occurrence_completions
						WHERE member_id = ? AND task_id = CAST(substr(?, 9) AS INTEGER) LIMIT 1`, member.id, tmpl.ID).Scan(&recordedTaskID)
					if err != nil && err != sql.ErrNoRows {
						return nil, err
					}
					sources[index].TaskID = recordedTaskID
				}
			}
			if id != "" {
				selected = append(selected, sources...)
			}
			addSummary(tmpl, sources)
		}
		for _, task := range tasks {
			taskID := fmt.Sprintf("vikunja:%d", task.ID)
			if (id != "" && taskID != id) || claimed[task.ID] || !adHocChoreAllowed(task, member.id, activeTemplates) {
				continue
			}
			tmpl := ChoreTemplate{ID: taskID, Title: task.Title, Icon: "📋", Recurrence: importedRecurrence(task), AssignedMembers: []string{member.id}, Active: true, IsAdHoc: true, CreatedAt: task.CreatedAt}
			state := "Linked"
			if !member.enabled {
				state = "Paused"
			}
			source := historySource(ChoreHistoryAssignment{MemberID: member.id, MemberName: member.name, ProjectID: member.projectID, State: state}, task)
			if id != "" {
				selected = append(selected, source)
			}
			addSummary(tmpl, []choreHistorySource{source})
		}
	}
	if id == "" {
		for _, summary := range summaries {
			result.Chores = append(result.Chores, *summary)
		}
		slices.SortStableFunc(result.Chores, func(a, b ChoreHistorySummary) int {
			return strings.Compare(strings.ToLower(a.Title), strings.ToLower(b.Title))
		})
		return result, nil
	}
	result.Chore = summaries[id]
	if result.Chore == nil {
		return nil, sql.ErrNoRows
	}
	if err := s.fillChoreHistory(ctx, result, selected, end); err != nil {
		return nil, err
	}
	return result, nil
}

func historySource(base ChoreHistoryAssignment, task VikunjaTask) choreHistorySource {
	base.TaskID, base.Schedule, base.NextDue = task.ID, choreScheduleLabel(task), task.DueDate
	if base.NextDue == "" {
		base.NextDue = task.StartDate
	}
	return choreHistorySource{ChoreHistoryAssignment: base, task: task}
}

func (s *ChoreTemplateService) fillChoreHistory(ctx context.Context, result *ChoreHistoryResult, sources []choreHistorySource, end time.Time) error {
	now := time.Now().In(s.loc)
	today := now.Format(time.DateOnly)
	if end.IsZero() || end.After(now) {
		end = now
	}
	start := end.AddDate(0, 0, -29)
	for _, source := range sources {
		if source.TaskID == 0 {
			continue
		}
		recorded := map[string]string{}
		earliest, err := s.historyCheckoffs(ctx, source, start.Format(time.DateOnly), end.Format(time.DateOnly), recorded)
		if err != nil {
			return err
		}
		if earliest != "" && earliest < start.Format(time.DateOnly) {
			result.PreviousEnd = start.AddDate(0, 0, -1).Format(time.DateOnly)
		}

		task := source.task
		if !result.Chore.Active && task.Recurring {
			// Archived templates have no recorded end date. Only show saved check-offs.
			task = VikunjaTask{}
		}
		if task.ID != 0 && task.Recurring {
			saved, err := ListRecurringCompletions(s.db, source.MemberID, source.ProjectID)
			if err != nil {
				return err
			}
			if occurrence, ok := saved[task.ID]; ok {
				task = occurrence.ChoreSchedule(task, s.loc)
			}
		}
		created, createdErr := time.Parse(time.RFC3339, task.CreatedAt)
		due := task.DueDate
		if due == "" {
			due = task.StartDate
		}
		dueAt, dueErr := time.Parse(time.RFC3339, due)
		doneAt, doneErr := time.Parse(time.RFC3339, task.DoneAt)
		startKey := start.Format(time.DateOnly)
		hasEarlierSchedule := task.Recurring && createdErr == nil && created.In(s.loc).Format(time.DateOnly) < startKey
		hasEarlierDue := dueErr == nil && dueAt.In(s.loc).Format(time.DateOnly) < startKey
		hasEarlierCheckoff := task.Done && doneErr == nil && doneAt.In(s.loc).Format(time.DateOnly) < startKey
		if hasEarlierSchedule || hasEarlierDue || hasEarlierCheckoff {
			result.PreviousEnd = start.AddDate(0, 0, -1).Format(time.DateOnly)
		}
		for day := end; !day.Before(start); day = day.AddDate(0, 0, -1) {
			key := day.Format(time.DateOnly)
			completedAt, done := recorded[key]
			status := ""
			if done {
				status = "done"
			} else if task.ID != 0 && (createdErr != nil || key >= created.In(s.loc).Format(time.DateOnly)) {
				scheduled := taskDueOn(task, day) || taskPreviouslyDueOn(task, day)
				if !task.Recurring && task.DueDate == "" && task.Done && doneErr == nil {
					scheduled = doneAt.In(s.loc).Format(time.DateOnly) == key
				}
				if !scheduled && key == today && task.DueDate == "" && task.StartDate == "" && !task.Done {
					scheduled = !task.Recurring || ChoreDayKey(task, now) == key
				}
				if scheduled {
					switch {
					case task.Done && !task.Recurring:
						status = "done"
						if doneErr == nil {
							completedAt = task.DoneAt
						}
					case key == today:
						status = "open"
					default:
						status = "unrecorded"
					}
				}
			}
			if status != "" {
				result.Entries = append(result.Entries, ChoreHistoryEntry{Date: key, MemberID: source.MemberID,
					MemberName: source.MemberName, TaskID: source.TaskID, Status: status, CompletedAt: completedAt})
			}
		}
	}
	slices.SortStableFunc(result.Entries, func(a, b ChoreHistoryEntry) int { return strings.Compare(b.Date, a.Date) })
	return nil
}

func (s *ChoreTemplateService) historyCheckoffs(ctx context.Context, source choreHistorySource, start, end string, recorded map[string]string) (string, error) {
	var first string
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MIN(date_key), '') FROM chore_occurrence_completions
		WHERE member_id = ? AND task_id = ?`, source.MemberID, source.TaskID).Scan(&first); err != nil {
		return "", err
	}
	rows, err := s.db.QueryContext(ctx, `SELECT date_key, completed_at FROM chore_occurrence_completions
		WHERE member_id = ? AND task_id = ? AND date_key BETWEEN ? AND ?`, source.MemberID, source.TaskID, start, end)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var date, completedAt string
		if err := rows.Scan(&date, &completedAt); err != nil {
			return "", err
		}
		recorded[date] = completedAt
	}
	return first, rows.Err()
}
