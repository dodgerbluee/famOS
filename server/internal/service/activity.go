package service

import (
	"context"
	"fmt"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

type ActivityService struct {
	db      *db.DB
	vikunja *VikunjaService
	loc     *time.Location
}

type ActivityDay struct {
	DateKey    string `json:"dateKey"`
	MemberID   string `json:"memberId"`
	MemberName string `json:"memberName"`
	Kind       string `json:"kind"`
	Total      int    `json:"total"`
	Completed  int    `json:"completed"`
}

func NewActivityService(database *db.DB, vikunja *VikunjaService, loc *time.Location) *ActivityService {
	return &ActivityService{db: database, vikunja: vikunja, loc: loc}
}

func (s *ActivityService) Snapshot(ctx context.Context, familyID string) error {
	rows, err := s.db.Query(`SELECT id, role, COALESCE(vikunja_project_id, 0) FROM family_members WHERE family_id = ? AND role != 'kiosk' AND (role != 'kid' OR chores_enabled = TRUE)`, familyID)
	if err != nil {
		return err
	}
	type member struct {
		id, role  string
		projectID int64
	}
	var members []member
	for rows.Next() {
		var m member
		if err := rows.Scan(&m.id, &m.role, &m.projectID); err != nil {
			rows.Close()
			return err
		}
		members = append(members, m)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}

	archived, err := s.archivedChores()
	if err != nil {
		return err
	}
	now := time.Now().In(s.loc)
	today := now.Format(time.DateOnly)
	for _, member := range members {
		if member.projectID == 0 {
			continue
		}
		tasks, err := s.vikunja.GetTasksForProject(ctx, member.projectID)
		if err != nil {
			continue
		}
		seen := make(map[int64]bool, len(tasks))
		for _, task := range tasks {
			seen[task.ID] = true
		}
		completedTasks, completedErr := s.vikunja.GetCompletedTasks(ctx, member.projectID)
		if completedErr == nil {
			for _, completed := range completedTasks {
				if seen[completed.ID] {
					continue
				}
				dueDate := completed.DueDate
				if dueDate == "" && member.role == "kid" {
					dueDate = completed.DoneAt
				}
				tasks = append(tasks, VikunjaTask{ID: completed.ID, Title: completed.Title, Labels: completed.Labels, Done: true, DueDate: dueDate, ProjectID: completed.ProjectID})
			}
		}
		kind := "task"
		if member.role == "kid" {
			kind = "chore"
		}
		completions, err := ListRecurringCompletions(s.db, member.id, member.projectID)
		if err != nil {
			return err
		}
		counts := map[string][2]int{}
		for _, task := range tasks {
			if archived(task) {
				continue
			}
			if completion, ok := completions[task.ID]; ok && member.role != "kid" && completion.StillCurrent(task, today) {
				// The task has moved on to its next date; the one before it is done.
				count := counts[completion.DateKey]
				counts[completion.DateKey] = [2]int{count[0] + 1, count[1] + 1}
			}
			if member.role != "kid" && task.DueDate == "" {
				continue
			}
			dateKey := today
			if task.DueDate != "" {
				if due, err := time.Parse(time.RFC3339, task.DueDate); err == nil {
					dateKey = due.In(s.loc).Format("2006-01-02")
				}
			}
			if member.role == "kid" && task.Recurring {
				completion, ok := completions[task.ID]
				if ok && completion.StillCurrent(task, today) && completion.DateKey == today {
					dateKey = today
					task.Done = true
				} else if occurrence := ChoreDayKey(completion.ChoreSchedule(task, s.loc), now); occurrence != "" {
					dateKey = occurrence
				} else if !task.fallsOnDate(dateKey) {
					continue
				}
			}
			count := counts[dateKey]
			count[0]++
			if task.Done {
				count[1]++
			}
			counts[dateKey] = count
		}
		if err := s.saveCounts(familyID, member.id, kind, today, counts, completedErr == nil); err != nil {
			return err
		}
	}
	return nil
}

// archivedChores recognizes tasks of chores that were removed. Those tasks stay
// where they are, but nobody has to do them any more.
func (s *ActivityService) archivedChores() (func(VikunjaTask) bool, error) {
	rows, err := s.db.Query(`SELECT chore.id, COALESCE(link.vikunja_task_id, 0) FROM chore_templates chore
		LEFT JOIN chore_template_tasks link ON link.template_id = chore.id WHERE chore.active = FALSE`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	templates, tasks := map[string]bool{}, map[int64]bool{}
	for rows.Next() {
		var template string
		var task int64
		if err := rows.Scan(&template, &task); err != nil {
			return nil, err
		}
		templates[template], tasks[task] = true, true
	}
	return func(task VikunjaTask) bool {
		if tasks[task.ID] || templates[fmt.Sprintf("vikunja:%d", task.ID)] {
			return true
		}
		return slices.ContainsFunc(task.Labels, func(label string) bool {
			template, ok := strings.CutPrefix(label, "template:")
			return ok && templates[template]
		})
	}, rows.Err()
}

// saveCounts keeps past days as they were. Today and later follow the lists as
// they are now, so a chore that was removed does not stay open.
func (s *ActivityService) saveCounts(familyID, memberID, kind, today string, counts map[string][2]int, complete bool) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if complete {
		if _, err := tx.Exec(`DELETE FROM work_activity_daily WHERE family_id = ? AND member_id = ? AND kind = ? AND date_key >= ?`,
			familyID, memberID, kind, today); err != nil {
			return err
		}
	}
	for dateKey, count := range counts {
		if _, err := tx.Exec(`INSERT INTO work_activity_daily (family_id, member_id, kind, date_key, total, completed)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT(family_id, member_id, kind, date_key) DO UPDATE SET
				total = MAX(total, excluded.total), completed = MAX(completed, excluded.completed), updated_at = CURRENT_TIMESTAMP`,
			familyID, memberID, kind, dateKey, count[0], count[1]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *ActivityService) SnapshotAll(ctx context.Context) error {
	rows, err := s.db.Query(`SELECT id FROM families`)
	if err != nil {
		return err
	}
	var familyIDs []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		familyIDs = append(familyIDs, id)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, familyID := range familyIDs {
		_ = s.Snapshot(ctx, familyID)
	}
	return nil
}

func (s *ActivityService) RecordCompletion(familyID, memberID, kind, dateKey string) error {
	_, err := s.db.Exec(`INSERT INTO work_activity_daily (family_id, member_id, kind, date_key, total, completed)
		VALUES (?, ?, ?, ?, 1, 1)
		ON CONFLICT(family_id, member_id, kind, date_key) DO UPDATE SET
		completed = MIN(total, completed + 1), updated_at = CURRENT_TIMESTAMP`, familyID, memberID, kind, dateKey)
	return err
}

func (s *ActivityService) RecordUncompletion(familyID, memberID, kind, dateKey string) error {
	_, err := s.db.Exec(`UPDATE work_activity_daily
		SET completed = MAX(0, completed - 1), updated_at = CURRENT_TIMESTAMP
		WHERE family_id = ? AND member_id = ? AND kind = ? AND date_key = ?`, familyID, memberID, kind, dateKey)
	return err
}

func (s *ActivityService) List(ctx context.Context, familyID string, days int) ([]ActivityDay, error) {
	_ = s.Snapshot(ctx, familyID)
	if days < 7 {
		days = 7
	}
	if days > 366 {
		days = 366
	}
	start := time.Now().In(s.loc).AddDate(0, 0, -days+1).Format("2006-01-02")
	rows, err := s.db.Query(`SELECT a.date_key, a.member_id, m.name, a.kind, a.total, a.completed
		FROM work_activity_daily a JOIN family_members m ON m.id = a.member_id
		WHERE a.family_id = ? AND a.date_key >= ? ORDER BY a.date_key, m.name`, familyID, start)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []ActivityDay{}
	for rows.Next() {
		var day ActivityDay
		if err := rows.Scan(&day.DateKey, &day.MemberID, &day.MemberName, &day.Kind, &day.Total, &day.Completed); err != nil {
			return nil, err
		}
		result = append(result, day)
	}
	sort.SliceStable(result, func(i, j int) bool { return result[i].DateKey < result[j].DateKey })
	return result, rows.Err()
}

func (s *ActivityService) MemberForProject(familyID string, projectID int64) (memberID, role string, err error) {
	err = s.db.QueryRow(`SELECT id, role FROM family_members WHERE family_id = ? AND vikunja_project_id = ? AND (role != 'kid' OR chores_enabled = TRUE)`, familyID, projectID).Scan(&memberID, &role)
	return
}
