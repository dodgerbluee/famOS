package service

import (
	"testing"
	"time"
)

func TestChoreWeekdays(t *testing.T) {
	for _, test := range []struct{ recurrence, days, want string }{
		{"daily", "531", "135"}, {"daily", "0123456", ""}, {"daily", "", ""}, {"weekly", "135", ""},
	} {
		if got, err := CleanWeekdays(test.recurrence, test.days); err != nil || got != test.want {
			t.Errorf("%s %q: %q, %v", test.recurrence, test.days, got, err)
		}
	}
	for _, bad := range []string{"7", "11", "1,3"} {
		if _, err := CleanWeekdays("daily", bad); err == nil {
			t.Errorf("%q is accepted", bad)
		}
	}
	task := VikunjaTask{Recurring: true, RepeatAfter: 86400, Weekdays: "135", DueDate: "2026-12-28T23:59:59Z", CreatedAt: "2026-12-01T00:00:00Z"}
	undated := task
	undated.DueDate = ""
	for day, want := range map[int]bool{28: true, 29: false, 30: true, 31: false} { // 28 December 2026 is a Monday.
		now := time.Date(2026, 12, day, 12, 0, 0, 0, time.UTC)
		if got := ChoreDayKey(task, now) != ""; got != want {
			t.Errorf("December %d: %v", day, got)
		}
		if got := ChoreDayKey(undated, now) != ""; got != want {
			t.Errorf("December %d without a date: %v", day, got)
		}
	}
	if !taskPreviouslyDueOn(task, time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)) || taskPreviouslyDueOn(task, time.Date(2026, 12, 24, 12, 0, 0, 0, time.UTC)) {
		t.Error("past days do not follow the chosen days")
	}
	if weekdaysLabel("12345") != "Weekdays" || weekdaysLabel("135") != "Mon, Wed, Fri" {
		t.Error(weekdaysLabel("135"))
	}
}
