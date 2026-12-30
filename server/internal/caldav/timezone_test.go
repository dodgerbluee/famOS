package caldav

import (
	"context"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestRepeatingEventsAreSavedInTheHouseholdsTimezone(t *testing.T) {
	chicago, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Skip(err)
	}
	calendar := &fakeCalendar{objects: map[string]string{}}
	server := httptest.NewServer(calendar)
	defer server.Close()
	client, ctx := NewCalDAVClient(chicago), context.Background()
	account := Account{Endpoint: server.URL + "/cals/family/"}
	start := time.Date(2027, 2, 1, 20, 0, 0, 0, chicago) // a Monday
	made, err := client.CreateCalDAVEvent(ctx, account.Endpoint, "", "", "", "Family", "Homework", "", "", start, start.Add(time.Hour), false, "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR")
	if err != nil {
		t.Fatal(err)
	}
	saved := func() string {
		for _, data := range calendar.objects {
			return strings.ReplaceAll(data, "\r\n ", "")
		}
		return ""
	}
	for _, want := range []string{
		"DTSTART;TZID=America/Chicago:20270201T200000", "TZID:America/Chicago",
		"BEGIN:DAYLIGHT", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU", "RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU",
		"TZOFFSETFROM:-0600", "TZOFFSETTO:-0500", "TZNAME:CDT",
	} {
		if !strings.Contains(saved(), want) {
			t.Errorf("saved event lacks %q:\n%s", want, saved())
		}
	}
	if err := client.SkipRepeat(ctx, account, made.UID, start.AddDate(0, 0, 1), false); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(saved(), "20270202T200000") || strings.Count(saved(), "BEGIN:VTIMEZONE") != 1 {
		t.Errorf("a skipped repeat should use the same timezone:\n%s", saved())
	}
	events, err := client.FetchCalDAV(ctx, account.Endpoint, "", "", "", "Family", start, start.AddDate(1, 0, 0))
	if err != nil || len(events) != 1 || !events[0].StartAt.Equal(start) || len(events[0].ExceptionDates) != 1 {
		t.Fatalf("read back %+v, %v", events, err)
	}
	// Two weeks around the clock change: always 8 PM, never on a weekend.
	for _, ev := range Expand(events, time.Date(2027, 3, 8, 0, 0, 0, 0, chicago), time.Date(2027, 3, 22, 0, 0, 0, 0, chicago)) {
		if local := ev.StartAt.In(chicago); local.Hour() != 20 || local.Weekday() == time.Saturday || local.Weekday() == time.Sunday {
			t.Errorf("happens %s", local)
		}
	}
}

func TestTimezoneDescriptions(t *testing.T) {
	start := time.Date(2027, 2, 1, 12, 0, 0, 0, time.UTC)
	for name, want := range map[string]struct {
		parts int
		rule  string
	}{
		"Europe/Berlin":    {2, "FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU"},
		"Australia/Sydney": {2, "FREQ=YEARLY;BYMONTH=4;BYDAY=1SU"},
		"Asia/Tokyo":       {1, ""},
	} {
		loc, err := time.LoadLocation(name)
		if err != nil {
			t.Skip(err)
		}
		zone := timezoneComponent(loc, start)
		rule := ""
		if prop := zone.Children[0].Props.Get("RRULE"); prop != nil {
			rule = prop.Value
		}
		if len(zone.Children) != want.parts || rule != want.rule {
			t.Errorf("%s: %d parts, rule %q", name, len(zone.Children), rule)
		}
	}
	// Morocco moved its clocks around Ramadan, so its changes are listed one by one.
	if loc, err := time.LoadLocation("Africa/Casablanca"); err == nil && timezoneComponent(loc, start).Children[0].Props.Get("RRULE") != nil {
		t.Error("Casablanca has no yearly rule")
	}
}
