package service

import (
	"encoding/json"
	"time"

	"github.com/sandershome/server/internal/db"
)

type TaskSchedule struct {
	Start, Due, End string
	Reminders       json.RawMessage
}

func (task VikunjaTask) Schedule() TaskSchedule {
	return TaskSchedule{Start: task.StartDate, Due: task.DueDate, End: task.EndDate, Reminders: task.Reminders}
}

type RecurringCompletion struct {
	DateKey, NextDateKey string
	Original, Next       TaskSchedule
}

func (c RecurringCompletion) StillCurrent(task VikunjaTask, today string) bool {
	return task.Recurring && !task.Done && today < c.NextDateKey &&
		task.DueDate == c.Next.Due && task.StartDate == c.Next.Start
}

func ListRecurringCompletions(database *db.DB, memberID string, projectID int64) (map[int64]RecurringCompletion, error) {
	rows, err := database.Query(`SELECT task_id, date_key, next_date_key, original_schedule, next_schedule
		FROM recurring_task_completions WHERE member_id = ? AND project_id = ?`, memberID, projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	completions := map[int64]RecurringCompletion{}
	for rows.Next() {
		var taskID int64
		var completion RecurringCompletion
		var original, next []byte
		if err := rows.Scan(&taskID, &completion.DateKey, &completion.NextDateKey, &original, &next); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(original, &completion.Original); err != nil {
			return nil, err
		}
		if err := json.Unmarshal(next, &completion.Next); err != nil {
			return nil, err
		}
		completions[taskID] = completion
	}
	return completions, rows.Err()
}

func SaveRecurringCompletion(database *db.DB, memberID string, before, after VikunjaTask, dateKey string, now time.Time, kid bool) error {
	nextDate := after.StartDate
	if kid || nextDate == "" {
		nextDate = after.DueDate
	}
	next, err := time.Parse(time.RFC3339, nextDate)
	if err != nil {
		next = advanceRecurringDate(now, before)
	}
	nextKey := next.In(now.Location()).Format(time.DateOnly)
	original, err := json.Marshal(before.Schedule())
	if err != nil {
		return err
	}
	updated, err := json.Marshal(after.Schedule())
	if err != nil {
		return err
	}
	_, err = database.Exec(`INSERT INTO recurring_task_completions
		(member_id, project_id, task_id, date_key, original_schedule, next_schedule, next_date_key)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(member_id, task_id) DO UPDATE SET project_id = excluded.project_id, date_key = excluded.date_key,
		original_schedule = excluded.original_schedule, next_schedule = excluded.next_schedule, next_date_key = excluded.next_date_key`,
		memberID, before.ProjectID, before.ID, dateKey, original, updated, nextKey)
	return err
}

func RemoveRecurringCompletion(database *db.DB, memberID string, taskID int64) error {
	_, err := database.Exec(`DELETE FROM recurring_task_completions WHERE member_id = ? AND task_id = ?`, memberID, taskID)
	return err
}

func advanceRecurringDate(date time.Time, task VikunjaTask) time.Time {
	if task.RepeatMode == VikunjaMonthlyRepeatMode {
		lastDay := time.Date(date.Year(), date.Month()+2, 0, 0, 0, 0, 0, date.Location()).Day()
		return time.Date(date.Year(), date.Month()+1, min(date.Day(), lastDay),
			date.Hour(), date.Minute(), date.Second(), date.Nanosecond(), date.Location())
	}
	return date.Add(time.Duration(task.RepeatAfter) * time.Second)
}

func taskDueOn(task VikunjaTask, day time.Time) bool {
	due, err := time.Parse(time.RFC3339, task.DueDate)
	if err != nil {
		// An undated chore has no future occurrence we can place on a calendar.
		return false
	}
	due = due.In(day.Location())
	target := day.Format(time.DateOnly)
	if due.Format(time.DateOnly) == target {
		return true
	}
	if !task.Recurring || task.RepeatMode == 2 || due.Format(time.DateOnly) > target {
		return false
	}
	if task.RepeatMode != VikunjaMonthlyRepeatMode && task.RepeatAfter > 0 {
		interval := time.Duration(task.RepeatAfter) * time.Second
		if interval <= 0 {
			return false
		}
		if delta := day.Sub(due); delta > 0 {
			due = due.Add(delta / interval * interval)
		}
	}
	for due.Format(time.DateOnly) < target {
		next := advanceRecurringDate(due, task)
		if !next.After(due) {
			return false
		}
		due = next
	}
	return due.Format(time.DateOnly) == target
}
