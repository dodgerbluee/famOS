package service

import (
	"context"
	"testing"
	"time"
)

func TestEventsRepeatOnChosenDays(t *testing.T) {
	svc, database, chicago := setupCalendarTest(t)
	if _, err := database.Exec(`INSERT INTO calendar_sources (id, name, type, url, color) VALUES ('home', 'Home', 'local', '', '#fff')`); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	at := func(day int) time.Time { return time.Date(2027, 2, day, 17, 0, 0, 0, chicago) } // February 1 is a Monday
	shown := func(from, to int) string {
		events, err := svc.GetEvents(at(from), at(to))
		if err != nil {
			t.Fatal(err)
		}
		days := ""
		for _, event := range events {
			start, _ := time.Parse(time.RFC3339, event.StartAt)
			days += start.In(chicago).Format("Jan 2,")
		}
		return days
	}
	for _, test := range []struct {
		name, repeat string
		start        int
		want         string
	}{
		{"two days a week", "weekly:MO,WE", 1, "Feb 1,Feb 3,Feb 8,Feb 10,Feb 15,Feb 17,"},
		{"made on another day", "weekly:MO,WE", 2, "Feb 3,Feb 8,Feb 10,Feb 15,Feb 17,"},
		{"every two weeks", "biweekly:TU,TH", 2, "Feb 2,Feb 4,Feb 16,Feb 18,"},
	} {
		event, err := svc.CreateEvent(ctx, "home", "", "Practice", "", "", at(test.start), at(test.start).Add(time.Hour), false, test.repeat, time.Time{})
		if err != nil {
			t.Fatalf("%s: %v", test.name, err)
		}
		if got := shown(0, 19); got != test.want {
			t.Errorf("%s: %s, want %s", test.name, got, test.want)
		}
		if err := svc.DeleteEvent(ctx, event.ID); err != nil {
			t.Fatal(err)
		}
	}
	for _, bad := range []string{"weekly:", "weekly:XX", "weekly:MO,MO", "daily:MO", "monthly:MO"} {
		if _, err := svc.CreateEvent(ctx, "home", "", "Odd", "", "", at(1), at(1).Add(time.Hour), false, bad, time.Time{}); err == nil {
			t.Errorf("accepted %q", bad)
		}
	}

	second, err := svc.CreateEvent(ctx, "home", "", "Book club", "", "", at(9), at(9).Add(time.Hour), false, "monthly-weekday", time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if got := shown(0, 28+31+30); got != "Feb 9,Mar 9,Apr 13," {
		t.Errorf("second Tuesday: %s", got)
	}
	// Moving the one in March to the last Friday moves them all.
	from, to, end := at(28+9), at(28+26), at(28+26).Add(time.Hour)
	if _, err := svc.UpdateEvent(ctx, second.ID, EventChange{Start: &to, End: &end, ShownStart: &from}); err != nil {
		t.Fatal(err)
	}
	if got := shown(0, 28+31+30); got != "Feb 26,Mar 26,Apr 23," {
		t.Errorf("after the move: %s", got)
	}
}
