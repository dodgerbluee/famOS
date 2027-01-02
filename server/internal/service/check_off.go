package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

// CheckOffService ticks and unticks chores and tasks. It keeps three things in
// step: the task list, the history of what was done, and a chore's reward.
type CheckOffService struct {
	db       *db.DB
	tasks    *VikunjaService
	chores   *ChoreTemplateService
	activity *ActivityService
	cash     *CashService
	loc      *time.Location
}

func NewCheckOffService(database *db.DB, tasks *VikunjaService, chores *ChoreTemplateService, activity *ActivityService, cash *CashService, loc *time.Location) *CheckOffService {
	return &CheckOffService{db: database, tasks: tasks, chores: chores, activity: activity, cash: cash, loc: loc}
}

var (
	ErrTaskNotFound = errors.New("task not found")
	ErrNotYourList  = errors.New("you can only check off your own list")
)

// NotNow is a rule that stands in the way, in words for the person who tapped.
type NotNow string

func (e NotNow) Error() string { return string(e) }

const (
	outsideWindow = NotNow("This chore is not planned for today.")
	dayIsOver     = NotNow("That day is over. An adult can change it by opening that day.")
)

// CheckOff is who taps which item.
type CheckOff struct {
	FamilyID string
	TaskID   int64
	// May says whether they may tick an item of this person.
	May func(ownerID, ownerRole string) bool
}

// CheckOffResult is what changed, for the other open screens.
type CheckOffResult struct {
	Changed     bool
	IsChore     bool
	CashChanged bool
	Payout      *ChorePayout
	// PayoutFailed means the chore is done but its reward could not be paid yet.
	PayoutFailed bool
}

// checkedItem is a task along with whose it is and its last repeat, if any.
type checkedItem struct {
	task       *VikunjaTask
	owner      string
	chore      bool
	completion *RecurringCompletion
}

func (i checkedItem) kind() string {
	if i.chore {
		return "chore"
	}
	return "task"
}

func (s *CheckOffService) load(ctx context.Context, tap CheckOff) (checkedItem, error) {
	var item checkedItem
	var err error
	if item.task, err = s.tasks.GetTask(ctx, tap.TaskID); err != nil || item.task == nil {
		return item, ErrTaskNotFound
	}
	owner, role, err := s.activity.MemberForProject(tap.FamilyID, item.task.ProjectID)
	if errors.Is(err, sql.ErrNoRows) {
		return item, ErrTaskNotFound
	}
	if err != nil {
		return item, fmt.Errorf("find whose task this is: %w", err)
	}
	if !tap.May(owner, role) {
		return item, ErrNotYourList
	}
	item.owner, item.chore = owner, role == "kid"
	if item.task.Recurring {
		completions, err := ListRecurringCompletions(s.db, owner, item.task.ProjectID)
		if err != nil {
			return item, fmt.Errorf("read completions: %w", err)
		}
		if completion, ok := completions[item.task.ID]; ok {
			item.completion = &completion
		}
	}
	return item, nil
}

// Complete ticks an item. Ticking one that is done already changes nothing. A
// chore counts for today, also a weekly one that was due earlier.
func (s *CheckOffService) Complete(ctx context.Context, tap CheckOff, now time.Time) (CheckOffResult, error) {
	unlock := s.chores.LockTaskChanges()
	defer unlock()
	item, err := s.load(ctx, tap)
	if err != nil {
		return CheckOffResult{}, err
	}
	return s.complete(ctx, tap, item, "", now)
}

// complete counts a chore for the given day, which is today when it is empty.
func (s *CheckOffService) complete(ctx context.Context, tap CheckOff, item checkedItem, day string, now time.Time) (CheckOffResult, error) {
	task := *item.task
	now = now.In(s.loc)
	today := now.Format(time.DateOnly)
	if task.Done || item.completion != nil && item.completion.StillCurrent(task, today) {
		return CheckOffResult{IsChore: item.chore}, nil
	}
	due, err := s.dueDay(item, now)
	if err != nil {
		return CheckOffResult{}, err
	}
	if !item.chore {
		day = due
	} else if day == "" {
		day = today
	}
	if item.chore {
		normalized := NormalizeChoreRepeat(task)
		if normalized.RepeatAfter != task.RepeatAfter {
			// Vikunja advances dates using the interval already stored on the
			// task, so repair that interval before marking the task done.
			if _, err := s.tasks.SetTaskDone(ctx, normalized, false, normalized.Schedule()); err != nil {
				return CheckOffResult{}, fmt.Errorf("repair chore repeat: %w", err)
			}
			task = normalized
		}
	}
	updated, err := s.tasks.SetTaskDone(ctx, task, true, task.Schedule())
	if err != nil {
		return CheckOffResult{}, fmt.Errorf("complete task: %w", err)
	}
	if err := s.remember(ctx, item, task, updated, day, due, now); err != nil {
		_, _ = s.tasks.SetTaskDone(context.WithoutCancel(ctx), task, false, task.Schedule())
		return CheckOffResult{}, fmt.Errorf("save completion: %w", err)
	}
	_ = s.activity.RecordCompletion(tap.FamilyID, item.owner, item.kind(), day)

	result := CheckOffResult{Changed: true, IsChore: item.chore}
	if item.chore {
		result.Payout, err = s.cash.PayChore(ctx, ChoreCompletionRef{
			MemberID: item.owner, TaskID: task.ID, Title: task.Title, Labels: task.Labels, DateKey: day, Recurring: task.Recurring,
		})
		result.PayoutFailed = err != nil
		result.CashChanged = result.Payout != nil
		if err != nil {
			logs.Warnf("pay chore %d for %s on %s: %v", task.ID, item.owner, day, err)
		}
	}
	return result, nil
}

// dueDay is the day this was planned for, or why it cannot be ticked now.
func (s *CheckOffService) dueDay(item checkedItem, now time.Time) (string, error) {
	task := *item.task
	if item.chore && task.Recurring {
		schedule := task
		if item.completion != nil {
			schedule = item.completion.ChoreSchedule(task, s.loc)
		}
		if day := ChoreDayKey(schedule, now); day != "" {
			return day, nil
		}
		return "", outsideWindow
	}
	today := now.Format(time.DateOnly)
	due, err := time.Parse(time.RFC3339, task.DueDate)
	if err != nil {
		return today, nil
	}
	day := due.In(s.loc).Format(time.DateOnly)
	if item.chore {
		if day > today {
			return "", NotNow("This chore is scheduled for a future day.")
		}
		if day < today {
			return "", dayIsOver
		}
	}
	return day, nil
}

// remember keeps what the task list forgets: a repeating task moves on to its
// next date, and a chore's row shows whether that day was done.
func (s *CheckOffService) remember(ctx context.Context, item checkedItem, task, updated VikunjaTask, day, due string, now time.Time) error {
	if task.Recurring {
		return SaveRecurringCompletion(s.db, item.owner, task, updated, day, due, now, item.chore)
	}
	if !item.chore {
		return nil
	}
	_, err := s.db.ExecContext(ctx, `INSERT INTO chore_occurrence_completions (member_id, task_id, date_key, completed_at)
		VALUES (?, ?, ?, ?) ON CONFLICT(member_id, task_id, date_key) DO UPDATE SET completed_at = excluded.completed_at`,
		item.owner, task.ID, day, now.Format(time.RFC3339Nano))
	return err
}

// Uncomplete unticks an item and takes back its reward. A chore only on its day.
func (s *CheckOffService) Uncomplete(ctx context.Context, tap CheckOff, now time.Time) (CheckOffResult, error) {
	unlock := s.chores.LockTaskChanges()
	defer unlock()
	item, err := s.load(ctx, tap)
	if err != nil {
		return CheckOffResult{}, err
	}
	return s.uncomplete(ctx, tap, item, false, now)
}

func (s *CheckOffService) uncomplete(ctx context.Context, tap CheckOff, item checkedItem, pastToo bool, now time.Time) (CheckOffResult, error) {
	task := *item.task
	now = now.In(s.loc)
	today := now.Format(time.DateOnly)
	schedule, day := task.Schedule(), today
	if due, err := time.Parse(time.RFC3339, schedule.Due); err == nil {
		day = due.In(s.loc).Format(time.DateOnly)
	} else if doneAt, err := time.Parse(time.RFC3339, task.DoneAt); err == nil && item.chore && task.Done && doneAt.Year() > 1 {
		day = doneAt.In(s.loc).Format(time.DateOnly)
	}
	undoRepeat := item.completion != nil && item.completion.StillCurrent(task, today)
	if undoRepeat {
		schedule, day = item.completion.Original, item.completion.DateKey
	}
	result := CheckOffResult{IsChore: item.chore}
	if !task.Done && !undoRepeat {
		return result, nil
	}
	reward := ChoreCompletionRef{MemberID: item.owner, TaskID: task.ID, DateKey: day, Recurring: task.Recurring}
	if item.chore {
		if day > today {
			return result, outsideWindow
		}
		if day < today && !pastToo {
			return result, dayIsOver
		}
		spent, err := s.cash.ChorePayoutSpent(ctx, reward)
		if err != nil {
			return result, fmt.Errorf("check reward: %w", err)
		}
		if spent {
			return result, NotNow("The reward for this chore is already spent, so it stays done.")
		}
		task = NormalizeChoreRepeat(task)
	}
	if _, err := s.tasks.SetTaskDone(ctx, task, false, schedule); err != nil {
		return result, fmt.Errorf("uncomplete task: %w", err)
	}
	if err := s.forget(ctx, item, day, undoRepeat); err != nil {
		return result, fmt.Errorf("update history: %w", err)
	}
	_ = s.activity.RecordUncompletion(tap.FamilyID, item.owner, item.kind(), day)
	result.Changed = true
	if item.chore {
		reversed, err := s.cash.ReverseChorePayout(ctx, reward)
		if err != nil {
			logs.Warnf("reverse chore payout %d for %s on %s: %v", task.ID, item.owner, day, err)
		}
		result.CashChanged = err == nil && reversed != 0
	}
	return result, nil
}

func (s *CheckOffService) forget(ctx context.Context, item checkedItem, day string, undoRepeat bool) error {
	if undoRepeat {
		return RemoveRecurringCompletion(s.db, item.owner, item.task.ID)
	}
	if !item.chore || item.task.Recurring {
		return nil
	}
	if item.task.DueDate == "" {
		if doneAt, err := time.Parse(time.RFC3339, item.task.DoneAt); err == nil {
			day = doneAt.In(s.loc).Format(time.DateOnly)
		}
	}
	_, err := s.db.ExecContext(ctx, `DELETE FROM chore_occurrence_completions
		WHERE member_id = ? AND task_id = ? AND date_key = ?`, item.owner, item.task.ID, day)
	return err
}
