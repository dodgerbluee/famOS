package service

import (
	"context"
	"fmt"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/logs"
)

const correctableDays = 14

// Correct changes what the history says about a chore on a day that is over, for
// an adult who knows better. The reward follows. The chore itself keeps its
// place on today's list, except a one-time chore, which is done or open once.
func (s *CheckOffService) Correct(ctx context.Context, tap CheckOff, day string, done bool, now time.Time) (CheckOffResult, error) {
	now = now.In(s.loc)
	at, err := s.chores.ParseDay(day)
	if err != nil {
		return CheckOffResult{}, NotNow("That is not a valid date.")
	}
	if today := now.Format(time.DateOnly); day >= today {
		return CheckOffResult{}, NotNow("Only days that are over can be corrected.")
	}
	if day < now.AddDate(0, 0, -correctableDays).Format(time.DateOnly) {
		return CheckOffResult{}, NotNow(fmt.Sprintf("Only the last %d days can be corrected.", correctableDays))
	}

	unlock := s.chores.LockTaskChanges()
	defer unlock()
	item, err := s.load(ctx, tap)
	if err != nil {
		return CheckOffResult{}, err
	}
	task := *item.task
	result := CheckOffResult{IsChore: true}
	was, listed, err := s.onDay(ctx, item, at)
	if err != nil {
		return result, err
	}
	if !item.chore || !listed {
		return result, NotNow("This chore was not planned for that day.")
	}
	if was == done {
		return result, nil
	}
	if done && weeklyChore(task) {
		// Done a few days late, it has its reward already.
		var late string
		err := s.db.QueryRowContext(ctx, `SELECT COALESCE(MIN(date_key), '') FROM chore_occurrence_completions
			WHERE member_id = ? AND task_id = ? AND date_key > ? AND date_key < ?`,
			item.owner, task.ID, day, at.AddDate(0, 0, 7).Format(time.DateOnly)).Scan(&late)
		if err != nil {
			return result, fmt.Errorf("read that week: %w", err)
		}
		if on, err := s.chores.ParseDay(late); err == nil {
			return result, NotNow(fmt.Sprintf("This was checked off on %s. Uncheck it there first.", on.Format("Monday, January 2")))
		}
		// Still open this week, so it also moves on to its next date.
		if due, err := s.dueDay(item, now); err == nil && due == day {
			return s.complete(ctx, tap, item, day, now)
		}
	}
	// A weekly chore that turns out not to be done is open again this week.
	if !done && weeklyChore(task) && item.completion != nil && item.completion.DateKey == day &&
		item.completion.StillCurrent(task, now.Format(time.DateOnly)) {
		return s.uncomplete(ctx, tap, item, true, now)
	}

	reward := ChoreCompletionRef{MemberID: item.owner, TaskID: task.ID, Title: task.Title, Labels: task.Labels, DateKey: day, Recurring: task.Recurring}
	if !done {
		spent, err := s.cash.ChorePayoutSpent(ctx, reward)
		if err != nil {
			return result, fmt.Errorf("check reward: %w", err)
		}
		if spent {
			return result, NotNow("The reward for this chore is already spent, so it stays done.")
		}
	}
	if !task.Recurring {
		if _, err := s.tasks.SetTaskDone(ctx, task, done, task.Schedule()); err != nil {
			return result, fmt.Errorf("change task: %w", err)
		}
	}
	if err := s.rewrite(ctx, item, day, done, now); err != nil {
		return result, fmt.Errorf("update history: %w", err)
	}
	result.Changed = true
	if done {
		_ = s.activity.RecordCompletion(tap.FamilyID, item.owner, item.kind(), day)
		result.Payout, err = s.cash.PayChore(ctx, reward)
		result.PayoutFailed, result.CashChanged = err != nil, result.Payout != nil
	} else {
		_ = s.activity.RecordUncompletion(tap.FamilyID, item.owner, item.kind(), day)
		var reversed int
		reversed, err = s.cash.ReverseChorePayout(ctx, reward)
		result.CashChanged = err == nil && reversed != 0
	}
	if err != nil {
		logs.Warnf("reward for corrected chore %d of %s on %s: %v", task.ID, item.owner, day, err)
	}
	return result, nil
}

// onDay says whether a chore was on this kid's list that day, and ticked.
func (s *CheckOffService) onDay(ctx context.Context, item checkedItem, day time.Time) (done, listed bool, err error) {
	board, err := s.chores.ListTemplatesForDay(ctx, day)
	if err != nil {
		return false, false, fmt.Errorf("read that day: %w", err)
	}
	for _, chore := range board {
		for _, task := range chore.Tasks {
			if task.MemberID == item.owner && task.VikunjaTaskID == item.task.ID {
				return task.Done, true, nil
			}
		}
	}
	return false, false, nil
}

func (s *CheckOffService) rewrite(ctx context.Context, item checkedItem, day string, done bool, now time.Time) error {
	if done {
		_, err := s.db.ExecContext(ctx, `INSERT INTO chore_occurrence_completions (member_id, task_id, date_key, completed_at)
			VALUES (?, ?, ?, ?) ON CONFLICT(member_id, task_id, date_key) DO NOTHING`, item.owner, item.task.ID, day, now.Format(time.RFC3339Nano))
		return err
	}
	if item.completion != nil && item.completion.DateKey == day {
		return RemoveRecurringCompletion(s.db, item.owner, item.task.ID)
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM chore_occurrence_completions
		WHERE member_id = ? AND task_id = ? AND date_key = ?`, item.owner, item.task.ID, day)
	return err
}
