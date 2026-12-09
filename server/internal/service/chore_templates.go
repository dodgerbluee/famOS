package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/db"
)

type VikunjaClient interface {
	CreateTask(ctx context.Context, params CreateTaskParams) (int64, error)
	DeleteTask(ctx context.Context, taskID int64) error
	UpdateChoreTask(ctx context.Context, taskID int64, update ChoreTaskUpdate) (VikunjaTask, error)
	GetTask(ctx context.Context, taskID int64) (*VikunjaTask, error)
	GetTasksForProject(ctx context.Context, projectID int64) ([]VikunjaTask, error)
}

type ChoreTemplateService struct {
	db      *db.DB
	vikunja VikunjaClient
	loc     *time.Location
	editMu  sync.Mutex
}

func NewChoreTemplateService(database *db.DB, vikunja VikunjaClient, locations ...*time.Location) *ChoreTemplateService {
	loc := time.Local
	if len(locations) > 0 && locations[0] != nil {
		loc = locations[0]
	}
	return &ChoreTemplateService{db: database, vikunja: vikunja, loc: loc}
}

type TemplateTask struct {
	MemberID      string `json:"memberId"`
	VikunjaTaskID int64  `json:"vikunjaTaskId"`
	Done          bool   `json:"done"`
}

type ChoreTemplate struct {
	ID              string         `json:"id"`
	Title           string         `json:"title"`
	Icon            string         `json:"icon"`
	Recurrence      string         `json:"recurrence"`
	RewardAmount    int            `json:"rewardAmount"`
	IsShared        bool           `json:"isShared"`
	AssignedMembers []string       `json:"assignedMembers"`
	VikunjaLabel    string         `json:"vikunjaLabel"`
	Active          bool           `json:"active"`
	CreatedAt       string         `json:"createdAt"`
	IsAdHoc         bool           `json:"isAdHoc,omitempty"`
	Tasks           []TemplateTask `json:"tasks,omitempty"`
}

type MemberTaskStatus struct {
	MemberID      string `json:"memberId"`
	VikunjaTaskID int64  `json:"vikunjaTaskId"`
	Done          bool   `json:"done"`
}

type ChoreTemplateWithStatus struct {
	ChoreTemplate
	Tasks             []MemberTaskStatus `json:"tasks"`
	ConfiguredMembers []string           `json:"configuredMembers,omitempty"`
	ScheduleLabel     string             `json:"scheduleLabel,omitempty"`
}

type CreateTemplateRequest struct {
	Title           string   `json:"title"`
	Icon            string   `json:"icon"`
	Recurrence      string   `json:"recurrence"`
	RewardAmount    int      `json:"rewardAmount"`
	AssignedMembers []string `json:"assignedMembers"`
}

func recurrenceToRepeatAfter(recurrence string) int64 {
	switch recurrence {
	case "daily":
		return 86400
	case "weekly":
		return 604800
	case "custom":
		return -1
	default:
		return 0
	}
}

func (s *ChoreTemplateService) CreateTemplate(ctx context.Context, req CreateTemplateRequest) (*ChoreTemplate, error) {
	id := uuid.New().String()
	label := fmt.Sprintf("template:%s", id)
	isShared := len(req.AssignedMembers) > 1

	if req.Recurrence == "" {
		req.Recurrence = "daily"
	}

	projects := make(map[string]int64, len(req.AssignedMembers))
	for _, memberID := range req.AssignedMembers {
		var projectID int64
		err := s.db.QueryRowContext(ctx, `SELECT COALESCE(vikunja_project_id, 0) FROM family_members
			WHERE id = ? AND role = 'kid' AND chores_enabled = TRUE`, memberID).Scan(&projectID)
		if err != nil || projectID == 0 {
			return nil, fmt.Errorf("assign only to participating kids with a Vikunja project")
		}
		projects[memberID] = projectID
	}

	membersJSON, err := json.Marshal(req.AssignedMembers)
	if err != nil {
		return nil, err
	}

	repeatAfter := recurrenceToRepeatAfter(req.Recurrence)
	now := time.Now().In(s.loc)
	dueDate := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 59, 0, s.loc).Format(time.RFC3339)

	taskIDs := make(map[string]int64, len(projects))
	saved := false
	defer func() {
		if saved || len(taskIDs) == 0 {
			return
		}
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 8*time.Second)
		defer cancel()
		for _, taskID := range taskIDs {
			_ = s.vikunja.DeleteTask(cleanup, taskID)
		}
	}()

	for _, memberID := range req.AssignedMembers {
		if _, exists := taskIDs[memberID]; exists {
			continue
		}
		labels := []string{label}
		if isShared {
			labels = append(labels, "shared")
		}

		taskID, err := s.vikunja.CreateTask(ctx, CreateTaskParams{
			ProjectID:   projects[memberID],
			Title:       req.Title,
			RepeatAfter: repeatAfter,
			DueDate:     dueDate,
			Labels:      labels,
		})
		if err != nil {
			return nil, fmt.Errorf("create vikunja task for member %s: %w", memberID, err)
		}
		taskIDs[memberID] = taskID
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO chore_templates (id, title, icon, recurrence, reward_amount, is_shared, assigned_members, vikunja_label)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
	`, id, req.Title, req.Icon, req.Recurrence, req.RewardAmount, isShared, string(membersJSON), label)
	if err != nil {
		return nil, fmt.Errorf("insert chore template: %w", err)
	}

	for memberID, taskID := range taskIDs {
		if _, err := tx.ExecContext(ctx, `INSERT INTO chore_template_tasks (template_id, member_id, vikunja_task_id)
			VALUES (?, ?, ?)`, id, memberID, taskID); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	saved = true

	return &ChoreTemplate{
		ID:              id,
		Title:           req.Title,
		Icon:            req.Icon,
		Recurrence:      req.Recurrence,
		RewardAmount:    req.RewardAmount,
		IsShared:        isShared,
		AssignedMembers: req.AssignedMembers,
		VikunjaLabel:    label,
		Active:          true,
	}, nil
}

func (s *ChoreTemplateService) ListTemplates() ([]ChoreTemplate, error) {
	return s.listTemplates("", false)
}

func (s *ChoreTemplateService) listTemplates(familyID string, includeArchived bool) ([]ChoreTemplate, error) {
	rows, err := s.db.Query(`
		SELECT id, title, icon, recurrence, reward_amount, is_shared, assigned_members, vikunja_label, active, created_at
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
		if err := rows.Scan(&t.ID, &t.Title, &t.Icon, &t.Recurrence, &t.RewardAmount, &t.IsShared, &membersJSON, &t.VikunjaLabel, &t.Active, &t.CreatedAt); err != nil {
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
	now := time.Now().In(s.loc)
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
			return taskVisibleOnChores(task, now, s.loc), task.Done, nil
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
			if !preview && now.Hour() < 3 && completion.DateKey == now.AddDate(0, 0, -1).Format(time.DateOnly) &&
				ChoreDayKey(effective, now) == "" && completion.StillCurrent(task, dayKey) {
				return true, true, nil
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
			return nil, fmt.Errorf("enable chores for this kid before assigning a new chore")
		}
		if projectID == 0 && assigned[memberID] {
			return nil, fmt.Errorf("assign only to kids with a Vikunja project")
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
			return nil, fmt.Errorf("choose a frequency before changing assignments on this chore")
		}
		for _, previousID := range previous {
			if !assigned[previousID] {
				return nil, fmt.Errorf("choose a frequency before changing assignments on this chore")
			}
		}
	}
	links, err := s.templateTaskLinks()
	if err != nil {
		return nil, err
	}
	now := time.Now().In(s.loc)
	dueDate := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 59, 0, s.loc).Format(time.RFC3339)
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
				return nil, fmt.Errorf("original recurring task is unavailable")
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
		UPDATE chore_templates SET title = ?, icon = ?, recurrence = ?, reward_amount = ?, is_shared = ?, assigned_members = ?
		WHERE id = ?
	`, req.Title, req.Icon, req.Recurrence, req.RewardAmount, isShared, string(membersJSON), id)
	if err != nil {
		return nil, fmt.Errorf("update chore template: %w", err)
	}

	return &ChoreTemplate{
		ID:              id,
		Title:           req.Title,
		Icon:            req.Icon,
		Recurrence:      req.Recurrence,
		RewardAmount:    req.RewardAmount,
		IsShared:        isShared,
		AssignedMembers: req.AssignedMembers,
		VikunjaLabel:    label,
		Active:          true,
		CreatedAt:       createdAt,
	}, nil
}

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
	if task.Title != req.Title || update.RepeatAfter >= 0 || update.Reopen {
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
			if err := SaveRecurringCompletion(s.db, memberID, task, updated, checkedOffToday, completedAt.In(s.loc), true); err != nil {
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
