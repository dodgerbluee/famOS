package caldav

import (
	"testing"
	"time"
)

func TestARepeatInTheSkippedHourMovesLater(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	start := time.Date(2027, 3, 10, 2, 30, 0, 0, loc)
	daily := ParsedEvent{UID: "early", Summary: "Early", StartAt: start, EndAt: start.Add(time.Hour), RecurrenceRule: "FREQ=DAILY"}
	from := time.Date(2027, 3, 13, 0, 0, 0, 0, loc)
	want := []string{"13 02:30-03:30", "14 03:30-04:30", "15 02:30-03:30"}
	got := Expand([]ParsedEvent{daily}, from, from.AddDate(0, 0, 3))
	if len(got) != len(want) {
		t.Fatalf("%d repeats", len(got))
	}
	for i, ev := range got {
		if at := ev.StartAt.In(loc).Format("02 15:04-") + ev.EndAt.In(loc).Format("15:04"); at != want[i] {
			t.Errorf("got %s, want %s", at, want[i])
		}
	}
}

func TestAWholeDayStaysOneDayWhenTheClocksChange(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	// March 14 and November 7 are the days that the clocks change in 2027.
	for _, first := range []time.Time{time.Date(2027, 3, 7, 0, 0, 0, 0, loc), time.Date(2027, 10, 31, 0, 0, 0, 0, loc)} {
		weekly := ParsedEvent{UID: "sunday", Summary: "Church", StartAt: first, EndAt: first.AddDate(0, 0, 1), AllDay: true, RecurrenceRule: "FREQ=WEEKLY"}
		got := Expand([]ParsedEvent{weekly}, first, first.AddDate(0, 0, 20))
		if len(got) != 3 {
			t.Fatalf("%d repeats", len(got))
		}
		for _, ev := range got {
			if want := ev.StartAt.AddDate(0, 0, 1); !ev.EndAt.Equal(want) {
				t.Errorf("%s ends %s", ev.StartAt, ev.EndAt)
			}
		}
	}
	events, err := ParseICS("\ufeffBEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:1\r\nDTSTAMP:20270101T000000Z\r\nDTSTART;VALUE=DATE:20270314\r\nSUMMARY:Pi day\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n", loc)
	if err != nil || len(events) != 1 {
		t.Fatalf("a file that starts with a byte order mark: %d events, %v", len(events), err)
	}
	if want := time.Date(2027, 3, 15, 0, 0, 0, 0, loc); !events[0].EndAt.Equal(want) {
		t.Errorf("a day without an end stops at %s", events[0].EndAt)
	}
}
