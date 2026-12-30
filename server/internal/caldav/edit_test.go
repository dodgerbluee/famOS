package caldav

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeCalendar speaks just enough CalDAV for discovery, lookup, save and delete.
type fakeCalendar struct {
	mu      sync.Mutex
	objects map[string]string
}

func (f *fakeCalendar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	multistatus := func(href, prop string) {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusMultiStatus)
		fmt.Fprintf(w, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">`)
		if href != "" {
			fmt.Fprintf(w, `<D:response><D:href>%s</D:href><D:propstat><D:prop>%s</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`, href, prop)
		}
		fmt.Fprint(w, `</D:multistatus>`)
	}
	body, _ := io.ReadAll(r.Body)
	switch r.Method {
	case "PROPFIND":
		switch {
		case strings.Contains(string(body), "current-user-principal"):
			multistatus(r.URL.Path, `<D:current-user-principal><D:href>/me/</D:href></D:current-user-principal>`)
		case strings.Contains(string(body), "calendar-home-set"):
			multistatus(r.URL.Path, `<C:calendar-home-set><D:href>/cals/</D:href></C:calendar-home-set>`)
		default:
			multistatus("/cals/family/", `<D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>Family</D:displayname>`)
		}
	case "REPORT":
		for path, data := range f.objects {
			multistatus(path, `<D:getetag>"1"</D:getetag><C:calendar-data>`+data+`</C:calendar-data>`)
			return
		}
		multistatus("", "")
	case http.MethodPut:
		f.objects[r.URL.Path] = string(body)
		w.WriteHeader(http.StatusNoContent)
	case http.MethodDelete:
		delete(f.objects, r.URL.Path)
		w.WriteHeader(http.StatusNoContent)
	default:
		w.WriteHeader(http.StatusMethodNotAllowed)
	}
}

const dentist = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Phone//EN\r\nBEGIN:VEVENT\r\nUID:abc\r\nDTSTAMP:20261201T000000Z\r\nDTSTART:20261230T150000Z\r\nDTEND:20261230T160000Z\r\nSUMMARY:Dentist\r\nLOCATION:Main St\r\nSEQUENCE:4\r\nBEGIN:VALARM\r\nACTION:DISPLAY\r\nDESCRIPTION:Leave now\r\nTRIGGER:-PT30M\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"

func TestEditsReachTheCalendarServer(t *testing.T) {
	calendar := &fakeCalendar{objects: map[string]string{"/cals/family/phone-made-name.ics": dentist}}
	server := httptest.NewServer(calendar)
	defer server.Close()
	client := NewCalDAVClient(time.UTC)
	account := Account{Endpoint: server.URL + "/cals/family/"}
	title, location := "Dentist, both kids", ""
	start := time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC)
	err := client.UpdateEvent(context.Background(), account, "abc", EventEdit{Title: &title, Location: &location, Start: start, End: start.Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	saved := calendar.objects["/cals/family/phone-made-name.ics"]
	for _, want := range []string{`SUMMARY:Dentist\, both kids`, "DTSTART:20261231T090000Z", "DTEND:20261231T100000Z", "SEQUENCE:5", "TRIGGER:-PT30M"} {
		if !strings.Contains(saved, want) {
			t.Errorf("saved event lacks %q:\n%s", want, saved)
		}
	}
	if strings.Contains(saved, "LOCATION") || len(calendar.objects) != 1 {
		t.Errorf("want one event with its location removed:\n%s", saved)
	}

	if err := client.DeleteEvent(context.Background(), account, "someone-else"); err != nil || len(calendar.objects) != 1 {
		t.Fatalf("deleting a missing event: %v, %d left", err, len(calendar.objects))
	}
	if err := client.DeleteEvent(context.Background(), account, "abc"); err != nil || len(calendar.objects) != 0 {
		t.Fatalf("delete: %v, %d left", err, len(calendar.objects))
	}
}

// One calendar that fails must not look like an account without its events.
func TestOneFailingCalendarIsReportedAndTheOtherKept(t *testing.T) {
	family := &fakeCalendar{objects: map[string]string{"/cals/family/abc.ics": dentist}}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/cals/work/") {
			http.Error(w, "down", http.StatusInternalServerError)
			return
		}
		if r.Method == "PROPFIND" && r.URL.Path == "/cals/" {
			calendar := func(path, name string) string {
				return `<D:response><D:href>` + path + `</D:href><D:propstat><D:prop><D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>` + name + `</D:displayname></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
			}
			w.Header().Set("Content-Type", "application/xml")
			w.WriteHeader(http.StatusMultiStatus)
			fmt.Fprint(w, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">`+calendar("/cals/family/", "Family")+calendar("/cals/work/", "Work")+`</D:multistatus>`)
			return
		}
		family.ServeHTTP(w, r)
	}))
	defer server.Close()
	events, err := NewCalDAVClient(time.UTC).FetchCalDAV(context.Background(), server.URL+"/", "", "", "", "Account", time.Now().AddDate(-1, 0, 0), time.Now().AddDate(1, 0, 0))
	if !errors.Is(err, ErrPartial) || len(events) != 1 || events[0].UID != "abc" {
		t.Fatalf("events %v, error %v", events, err)
	}
}

func TestOneRepeatIsRemovedOnTheCalendarServer(t *testing.T) {
	const path = "/cals/family/swim.ics"
	event := func(lines ...string) string {
		return "BEGIN:VEVENT\r\nUID:swim\r\nDTSTAMP:20261201T000000Z\r\n" + strings.Join(lines, "\r\n") + "\r\nEND:VEVENT\r\n"
	}
	series := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Phone//EN\r\n" +
		event("DTSTART:20270104T180000Z", "DTEND:20270104T190000Z", "RRULE:FREQ=WEEKLY", "SUMMARY:Swim") +
		event("RECURRENCE-ID:20270118T180000Z", "DTSTART:20270118T200000Z", "DTEND:20270118T210000Z", "SUMMARY:Late swim") +
		"END:VCALENDAR\r\n"
	calendar := &fakeCalendar{objects: map[string]string{path: series}}
	server := httptest.NewServer(calendar)
	defer server.Close()
	client := NewCalDAVClient(time.UTC)
	account := Account{Endpoint: server.URL + "/cals/family/"}
	starts := func() (got []string) {
		events, err := client.FetchCalDAV(context.Background(), account.Endpoint, "", "", "", "Family", time.Now().AddDate(-1, 0, 0), time.Now().AddDate(1, 0, 0))
		if err != nil {
			t.Fatal(err)
		}
		from := time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)
		for _, e := range Expand(events, from, from.AddDate(0, 0, 36)) {
			got = append(got, e.StartAt.Format("0102T15"))
		}
		return got
	}
	want := func(days string) {
		t.Helper()
		if got := strings.Join(starts(), " "); got != days {
			t.Fatalf("%s, want %s\n%s", got, days, calendar.objects[path])
		}
	}
	at := func(day int) time.Time { return time.Date(2027, 1, day, 18, 0, 0, 0, time.UTC) }
	want("0104T18 0111T18 0118T20 0125T18 0201T18")
	for _, day := range []int{11, 18} {
		if err := client.SkipRepeat(context.Background(), account, "swim", at(day), false); err != nil {
			t.Fatal(err)
		}
	}
	want("0104T18 0125T18 0201T18")
	if err := client.EndRepeats(context.Background(), account, "swim", "FREQ=WEEKLY;UNTIL=20270131T235959Z", at(32)); err != nil {
		t.Fatal(err)
	}
	want("0104T18 0125T18")
}

func TestTheLastDayOfAnAllDaySeriesCounts(t *testing.T) {
	chicago, _ := time.LoadLocation("America/Chicago")
	for _, loc := range []*time.Location{chicago, time.UTC, time.FixedZone("east", 13*3600)} {
		start := time.Date(2027, 3, 1, 0, 0, 0, 0, loc)
		camp := ParsedEvent{UID: "camp", StartAt: start, EndAt: start.AddDate(0, 0, 1), AllDay: true, RecurrenceRule: "FREQ=DAILY;UNTIL=20270304"}
		if got := len(Expand([]ParsedEvent{camp}, start, start.AddDate(0, 0, 10))); got != 4 {
			t.Errorf("%s: %d days, want 4", loc, got)
		}
	}
}
