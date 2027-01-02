package service

import (
	"context"
	"strings"
	"testing"
	"time"
)

// What was finished yesterday must not come back ticked on today's list.
func TestFinishedChoresLeaveTheListAtMidnight(t *testing.T) {
	svc, vikunja, database := setupTemplateTest(t)
	svc.loc = time.UTC
	friday := time.Date(2027, 1, 1, 18, 0, 0, 0, time.UTC)
	due := func(days int) string {
		return time.Date(2027, 1, 1+days, 23, 59, 59, 0, time.UTC).Format(time.RFC3339)
	}
	var kid string
	var project int64
	if err := database.QueryRow(`SELECT id, vikunja_project_id FROM family_members WHERE role = 'kid' AND vikunja_project_id > 0 ORDER BY id LIMIT 1`).Scan(&kid, &project); err != nil {
		t.Fatal(err)
	}
	task := func(id int64, title string, repeat int64, dueDate string) VikunjaTask {
		return VikunjaTask{ID: id, ProjectID: project, Title: title, Recurring: repeat > 0, RepeatAfter: repeat, DueDate: dueDate, CreatedAt: "2026-12-01T00:00:00Z"}
	}
	weekly, late, daily := task(1, "Weekly", 604800, due(0)), task(2, "Ticked late", 604800, due(0)), task(3, "Daily", 86400, due(0))
	missed := task(4, "Missed", 604800, due(0))
	undated, once := task(5, "Undated", 0, ""), task(6, "Once", 0, due(0))
	for _, one := range []*VikunjaTask{&undated, &once} {
		one.Done, one.DoneAt = true, friday.Format(time.RFC3339)
	}
	tick := func(before VikunjaTask, at time.Time, days int) VikunjaTask {
		t.Helper()
		after := before
		after.DueDate = due(days)
		if err := SaveRecurringCompletion(database, kid, before, after, "2027-01-01", at, true); err != nil {
			t.Fatal(err)
		}
		return after
	}
	night := time.Date(2027, 1, 2, 1, 30, 0, 0, time.UTC)
	tasks := []VikunjaTask{tick(weekly, friday, 7), late, tick(daily, friday, 1), missed, undated, once}
	board := func(at time.Time) string {
		t.Helper()
		vikunja.projectTasks = map[int64][]VikunjaTask{project: tasks}
		svc.now = func() time.Time { return at }
		list, err := svc.ListTemplatesWithStatus(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		var shown []string
		for _, chore := range list {
			mark := ""
			if chore.Tasks[0].Done {
				mark = " done"
			}
			shown = append(shown, chore.Title+mark)
		}
		return strings.Join(shown, ", ")
	}
	for _, step := range []struct {
		at   time.Time
		want string
	}{
		{friday, "Weekly done, Ticked late, Daily done, Missed, Undated done, Once done"},
		{night, "Ticked late, Daily, Missed"},
	} {
		if got := board(step.at); got != step.want {
			t.Errorf("%s:\n got %s\nwant %s", step.at, got, step.want)
		}
	}
	// A tap after midnight stays in view for a moment, so it can be taken back.
	tasks[1] = tick(late, night, 7)
	if got := board(night.Add(time.Minute)); got != "Ticked late done, Daily, Missed" {
		t.Error("after a late tick:", got)
	}
	if got := board(time.Date(2027, 1, 2, 9, 0, 0, 0, time.UTC)); got != "Daily, Missed" {
		t.Error("in the morning:", got)
	}
	// One that is done late by day stays until that day is over.
	tasks[3] = tick(missed, time.Date(2027, 1, 2, 9, 0, 0, 0, time.UTC), 7)
	if got := board(time.Date(2027, 1, 2, 20, 0, 0, 0, time.UTC)); got != "Daily, Missed done" {
		t.Error("in the evening:", got)
	}
	tasks[3] = missed
	if _, err := database.Exec(`DELETE FROM recurring_task_completions WHERE task_id = 4`); err != nil {
		t.Fatal(err)
	}
	// A missed weekly chore waits all week. A finished one is gone the next day.
	if got := board(time.Date(2027, 1, 5, 9, 0, 0, 0, time.UTC)); got != "Daily, Missed" {
		t.Error("days later:", got)
	}
	if got := board(time.Date(2027, 1, 8, 9, 0, 0, 0, time.UTC)); got != "Weekly, Ticked late, Daily, Missed" {
		t.Error("a week later:", got)
	}
}
