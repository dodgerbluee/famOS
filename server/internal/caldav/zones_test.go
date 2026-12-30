package caldav

import (
	"strings"
	"testing"
	"time"
)

func TestWindowsZonesExist(t *testing.T) {
	for windows, name := range windowsZones {
		if _, err := time.LoadLocation(name); err != nil {
			t.Errorf("%s: %v", windows, err)
		}
	}
	for _, name := range commonZones {
		if _, err := time.LoadLocation(name); err != nil {
			t.Error(err)
		}
	}
}

func TestEventsKeepTheirTimeInAnyZoneName(t *testing.T) {
	chicago, _ := time.LoadLocation("America/Chicago")
	eastern := `BEGIN:VTIMEZONE
TZID:%
BEGIN:STANDARD
DTSTART:16010101T020000
TZOFFSETFROM:-0400
TZOFFSETTO:-0500
RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:-0500
TZOFFSETTO:-0400
RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3
END:DAYLIGHT
END:VTIMEZONE
`
	for _, test := range []struct{ name, zone, described, want string }{
		{"Outlook", "Central Standard Time", "", "2026-07-30T19:00:00Z"},
		{"Outlook, elsewhere", "Pacific Standard Time", "", "2026-07-30T21:00:00Z"},
		{"in quotes", `"Eastern Standard Time"`, "", "2026-07-30T18:00:00Z"},
		{"with an address in front", "/example.org/20050126_1/America/Denver", "", "2026-07-30T20:00:00Z"},
		{"made up but described", "Customized Time Zone", eastern, "2026-07-30T18:00:00Z"},
		{"unknown", "Our house", "", "2026-07-30T19:00:00Z"},
		{"usual", "Europe/Berlin", "", "2026-07-30T12:00:00Z"},
	} {
		ics := "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//x//y//EN\n" + strings.ReplaceAll(test.described, "%", test.zone) +
			"BEGIN:VEVENT\nUID:a\nDTSTAMP:20260101T000000Z\nSUMMARY:Meeting\nDTSTART;TZID=" + test.zone + ":20260730T140000\nDTEND;TZID=" + test.zone +
			":20260730T150000\nRRULE:FREQ=WEEKLY\nEXDATE;TZID=" + test.zone + ":20260806T140000\nEND:VEVENT\nEND:VCALENDAR\n"
		events, err := ParseICS(strings.ReplaceAll(ics, "\n", "\r\n"), chicago)
		if err != nil || len(events) != 1 {
			t.Errorf("%s: got %d events, %v", test.name, len(events), err)
			continue
		}
		ev := events[0]
		if got := ev.StartAt.UTC().Format(time.RFC3339); got != test.want {
			t.Errorf("%s: starts %s, want %s", test.name, got, test.want)
		}
		if ev.EndAt.Sub(ev.StartAt) != time.Hour || len(ev.ExceptionDates) != 1 {
			t.Errorf("%s: end %v, skipped %v", test.name, ev.EndAt, ev.ExceptionDates)
		}
	}
}

func TestRulesThatNeverEndDoNotHoldUpTheCalendar(t *testing.T) {
	start := time.Date(2020, 1, 1, 9, 0, 0, 0, time.UTC)
	from := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	for _, rule := range []string{
		"FREQ=SECONDLY", "freq=minutely", "FREQ=HOURLY;BYMONTH=2;BYMONTHDAY=30",
		"FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30", "FREQ=DAILY;INTERVAL=0",
		"FREQ=DAILY;BYHOUR=1,2,3,4,5,6,7,8,9;BYMINUTE=1,2,3,4,5,6,7,8,9;BYSECOND=1,2,3,4,5,6,7,8,9",
	} {
		began := time.Now()
		got := Expand([]ParsedEvent{{UID: "a", StartAt: start, EndAt: start.Add(time.Hour), RecurrenceRule: rule}}, from, from.AddDate(0, 1, 0))
		if took := time.Since(began); took > 30*time.Second {
			t.Errorf("%s took %v", rule, took)
		} else {
			t.Logf("%s: %d in %v", rule, len(got), took)
		}
	}
	daily := Expand([]ParsedEvent{{UID: "a", StartAt: start.AddDate(-50, 0, 0), EndAt: start.AddDate(-50, 0, 0).Add(time.Hour), RecurrenceRule: "FREQ=DAILY"}}, from, from.AddDate(0, 0, 7))
	if len(daily) != 7 {
		t.Errorf("a daily event since 1970 shows %d of 7 days", len(daily))
	}
}
