package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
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
	now     func() time.Time
}

func NewChoreTemplateService(database *db.DB, vikunja VikunjaClient, locations ...*time.Location) *ChoreTemplateService {
	loc := time.Local
	if len(locations) > 0 && locations[0] != nil {
		loc = locations[0]
	}
	return &ChoreTemplateService{db: database, vikunja: vikunja, loc: loc, now: time.Now}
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
	Weekdays        string         `json:"weekdays,omitempty"`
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
	Title      string `json:"title"`
	Icon       string `json:"icon"`
	Recurrence string `json:"recurrence"`
	// Weekdays limits a daily chore to these days; see CleanWeekdays.
	Weekdays        string   `json:"weekdays"`
	RewardAmount    int      `json:"rewardAmount"`
	AssignedMembers []string `json:"assignedMembers"`
	// FirstDay is when a weekly chore starts or a one-time chore is due. Empty
	// is today for a new chore, and no change for an existing one.
	FirstDay string `json:"firstDay"`
}

// dueOn is the end of the first day, or of today.
func (s *ChoreTemplateService) dueOn(firstDay string, now time.Time) string {
	day, err := time.ParseInLocation(time.DateOnly, firstDay, s.loc)
	if err != nil {
		day = now
	}
	return time.Date(day.Year(), day.Month(), day.Day(), 23, 59, 59, 0, s.loc).Format(time.RFC3339)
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

// ErrChoreMembers is about who was picked, not about the server.
var ErrChoreMembers = errors.New("choose kids who take part in chores and whose task list is ready")

func (s *ChoreTemplateService) CreateTemplate(ctx context.Context, req CreateTemplateRequest) (*ChoreTemplate, error) {
	id := uuid.New().String()
	label := fmt.Sprintf("template:%s", id)
	req.AssignedMembers = withoutRepeats(req.AssignedMembers)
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
			return nil, ErrChoreMembers
		}
		projects[memberID] = projectID
	}

	membersJSON, err := json.Marshal(req.AssignedMembers)
	if err != nil {
		return nil, err
	}

	repeatAfter := recurrenceToRepeatAfter(req.Recurrence)
	now := time.Now().In(s.loc)
	dueDate := s.dueOn(req.FirstDay, now)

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
		INSERT INTO chore_templates (id, title, icon, recurrence, weekdays, reward_amount, is_shared, assigned_members, vikunja_label)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, req.Title, req.Icon, req.Recurrence, req.Weekdays, req.RewardAmount, isShared, string(membersJSON), label)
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
		Weekdays:        req.Weekdays,
		RewardAmount:    req.RewardAmount,
		IsShared:        isShared,
		AssignedMembers: req.AssignedMembers,
		VikunjaLabel:    label,
		Active:          true,
	}, nil
}

// Today is the household's date.
func (s *ChoreTemplateService) Today() string {
	return time.Now().In(s.loc).Format(time.DateOnly)
}

func withoutRepeats(ids []string) []string {
	kept := make([]string, 0, len(ids))
	for _, id := range ids {
		if !slices.Contains(kept, id) {
			kept = append(kept, id)
		}
	}
	return kept
}
