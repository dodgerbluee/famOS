package service

import (
	"context"
	"errors"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

type CompletedTaskFetcher interface {
	GetCompletedTasks(ctx context.Context, projectID int64) ([]CompletedTask, error)
}

type ChorePollerService struct {
	db      *db.DB
	fetcher CompletedTaskFetcher
	cash    *SandersCashService
}

func NewChorePollerService(database *db.DB, fetcher CompletedTaskFetcher, cash *SandersCashService) *ChorePollerService {
	return &ChorePollerService{db: database, fetcher: fetcher, cash: cash}
}

// Poll pays one-time chores that were finished in Vikunja itself. Check-offs in
// this app pay immediately. It reports whether any balance changed.
func (s *ChorePollerService) Poll(ctx context.Context) (bool, error) {
	rows, err := s.db.Query(`
		SELECT fm.id, fm.vikunja_project_id
		FROM family_members fm
		WHERE fm.role = 'kid' AND fm.chores_enabled = TRUE AND fm.vikunja_project_id > 0
	`)
	if err != nil {
		return false, err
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
			return false, err
		}
		kids = append(kids, kp)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return false, err
	}

	var failures error
	paid := false
	for _, kid := range kids {
		tasks, err := s.fetcher.GetCompletedTasks(ctx, kid.projectID)
		if err != nil {
			continue
		}

		for _, task := range tasks {
			dateKey := task.DueDate
			if dateKey == "" {
				dateKey = task.DoneAt
			}
			if len(dateKey) > 10 {
				dateKey = dateKey[:10]
			}
			payout, err := s.cash.PayChore(ctx, ChoreCompletionRef{
				MemberID: kid.memberID, TaskID: task.ID, Title: task.Title, Labels: task.Labels, DateKey: dateKey,
			})
			if err != nil {
				failures = errors.Join(failures, err)
			} else if payout != nil {
				paid = true
			}
		}
	}
	return paid, failures
}
