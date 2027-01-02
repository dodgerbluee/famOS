package service

import (
	"testing"
	"time"
)

func TestChoreOccurrencesKeepDailyAndWeeklySchedules(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	friday := time.Date(2026, time.March, 13, 12, 0, 0, 0, loc)
	saturday := friday.AddDate(0, 0, 1)
	daily := VikunjaTask{Recurring: true, RepeatAfter: 1, DueDate: "2026-03-10T23:59:00-05:00"}
	weekly := VikunjaTask{Recurring: true, RepeatAfter: 7, DueDate: "2026-03-06T23:59:00-06:00"}
	if got := ChoreDayKey(daily, friday); got != "2026-03-13" || !taskDueOn(daily, saturday) {
		t.Fatalf("overdue daily chore missing from today or tomorrow: %q", got)
	}
	if got := ChoreDayKey(weekly, friday); got != "2026-03-13" || taskDueOn(weekly, saturday) {
		t.Fatalf("overdue weekly chore should land on Friday, not Saturday: %q", got)
	}
	night := time.Date(2026, time.March, 14, 1, 0, 0, 0, loc)
	if got := ChoreDayKey(daily, night); got != "2026-03-14" {
		t.Fatalf("after midnight a daily chore is today's: %q", got)
	}
	fridays := daily
	fridays.Weekdays = "5"
	if got := ChoreDayKey(fridays, night); got != "" {
		t.Fatalf("Friday's chore is still open after midnight: %q", got)
	}
	for days := 1; days < 7; days++ {
		if got := ChoreDayKey(weekly, friday.AddDate(0, 0, days)); got != "2026-03-13" {
			t.Fatalf("%d days later the weekly chore should still be open for Friday: %q", days, got)
		}
	}
	if got := ChoreDayKey(weekly, friday.AddDate(0, 0, 7)); got != "2026-03-20" {
		t.Fatalf("weekly chore should start again on its next day: %q", got)
	}
	if got := ChoreDayKey(weekly, time.Date(2026, time.March, 5, 12, 0, 0, 0, loc)); got != "" {
		t.Fatalf("weekly chore showed before its first day: %q", got)
	}
	daily.Done = true
	if got := ChoreDayKey(daily, friday); got != "" {
		t.Fatalf("externally completed task was projected forward: %q", got)
	}
}

func TestFutureChoreOccurrencesUseAvailableSchedule(t *testing.T) {
	day := time.Date(2026, time.December, 5, 0, 0, 0, 0, time.UTC)
	daily := VikunjaTask{Recurring: true, RepeatAfter: 86400}
	if !taskDueOn(daily, day) {
		t.Fatal("undated daily chore should appear in the next-day preview")
	}
	weekly := VikunjaTask{Recurring: true, RepeatAfter: 604800, StartDate: "2026-11-28T10:00:00Z"}
	if !taskDueOn(weekly, day) || taskDueOn(weekly, day.AddDate(0, 0, 1)) {
		t.Fatal("weekly chore should use its start date when it has no due date")
	}
	weekly.StartDate = ""
	if taskDueOn(weekly, day) {
		t.Fatal("weekly chore with no schedule anchor should not be assigned an arbitrary weekday")
	}
}
