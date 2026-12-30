package service

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// phoneCalendar is a small CalDAV server that, like real ones, answers only with
// the events in the range it is asked for.
type phoneCalendar struct {
	mu      sync.Mutex
	objects map[string]string
	// before runs after an answer is made up and before it is sent.
	before func()
}

var (
	askedRange = regexp.MustCompile(`time-range[^>]*start="(\d{8}T\d{6}Z)"[^>]*end="(\d{8}T\d{6}Z)"`)
	askedEvent = regexp.MustCompile(`text-match[^>]*>([^<]+)<`)
	startsAt   = regexp.MustCompile(`DTSTART[^:]*:(\d{8})`)
)

func (p *phoneCalendar) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	asked := string(body)
	answer := func(parts ...string) {
		w.Header().Set("Content-Type", "application/xml")
		w.WriteHeader(http.StatusMultiStatus)
		fmt.Fprint(w, `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">`)
		for i := 0; i < len(parts); i += 2 {
			fmt.Fprintf(w, `<D:response><D:href>%s</D:href><D:propstat><D:prop>%s</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`, parts[i], parts[i+1])
		}
		fmt.Fprint(w, `</D:multistatus>`)
	}
	switch r.Method {
	case "PROPFIND":
		switch {
		case strings.Contains(asked, "current-user-principal"):
			answer(r.URL.Path, `<D:current-user-principal><D:href>/me/</D:href></D:current-user-principal>`)
		case strings.Contains(asked, "calendar-home-set"):
			answer(r.URL.Path, `<C:calendar-home-set><D:href>/cals/</D:href></C:calendar-home-set>`)
		default:
			answer("/cals/family/", `<D:resourcetype><D:collection/><C:calendar/></D:resourcetype><D:displayname>Family</D:displayname>`)
		}
	case "REPORT":
		p.mu.Lock()
		var found []string
		for path, data := range p.objects {
			if limits := askedRange.FindStringSubmatch(asked); limits != nil {
				if at := startsAt.FindStringSubmatch(data)[1]; at < limits[1] || at > limits[2] {
					continue
				}
			}
			if uid := askedEvent.FindStringSubmatch(asked); uid != nil && !strings.Contains(data, uid[1]) {
				continue
			}
			found = append(found, path, `<D:getetag>"1"</D:getetag><C:calendar-data>`+data+`</C:calendar-data>`)
		}
		before := p.before
		if askedRange.MatchString(asked) {
			p.before = nil
		} else {
			before = nil
		}
		p.mu.Unlock()
		if before != nil {
			before()
		}
		answer(found...)
	case http.MethodPut:
		p.mu.Lock()
		p.objects[r.URL.Path] = asked
		p.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	case http.MethodDelete:
		p.mu.Lock()
		delete(p.objects, r.URL.Path)
		p.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	}
}

func phoneSetup(t *testing.T) (*CalendarService, *phoneCalendar, string, func() string) {
	t.Helper()
	phone := &phoneCalendar{objects: map[string]string{}}
	server := httptest.NewServer(phone)
	t.Cleanup(server.Close)
	svc, database, _ := setupCalendarTest(t)
	id := insertSource(t, database)
	if _, err := database.Exec(`UPDATE calendar_sources SET type = 'caldav', url = ? WHERE id = ?`, server.URL+"/cals/family/", id); err != nil {
		t.Fatal(err)
	}
	return svc, phone, id, func() string {
		var titles string
		if err := database.QueryRow(`SELECT COALESCE(group_concat(title, ','), '') FROM (SELECT title FROM calendar_events ORDER BY title)`).Scan(&titles); err != nil {
			t.Fatal(err)
		}
		return titles
	}
}

func TestSyncKeepsWhatItDidNotAskFor(t *testing.T) {
	svc, phone, id, stored := phoneSetup(t)
	ctx, now := context.Background(), time.Now().Truncate(time.Hour)
	add := func(title string, start time.Time) {
		t.Helper()
		if _, err := svc.CreateEvent(ctx, id, "", title, "", "", start, start.Add(time.Hour), false, "", time.Time{}); err != nil {
			t.Fatal(err)
		}
	}
	add("a next week", now.AddDate(0, 0, 7))
	add("b in eight months", now.AddDate(0, 8, 0))
	add("c in seven years", now.AddDate(7, 0, 0))
	svc.changed = map[string]time.Time{} // as if added long ago
	sync := func(want string) {
		t.Helper()
		if _, err := svc.SyncSource(ctx, id); err != nil {
			t.Fatal(err)
		}
		if got := stored(); got != want {
			t.Fatalf("stored %q, want %q", got, want)
		}
	}
	sync("a next week,b in eight months,c in seven years")
	for path, data := range phone.objects {
		if strings.Contains(data, "eight months") {
			delete(phone.objects, path)
		}
	}
	sync("a next week,c in seven years")
}

func TestChangesMadeDuringASyncStay(t *testing.T) {
	svc, phone, id, stored := phoneSetup(t)
	ctx, start := context.Background(), time.Now().Add(time.Hour)
	add := func(title string) *CalendarEvent {
		event, err := svc.CreateEvent(ctx, id, "", title, "", "", start, start.Add(time.Hour), false, "", time.Time{})
		if err != nil {
			t.Error(err)
		}
		return event
	}
	kept, removed := add("old name"), add("removed")
	svc.changed = map[string]time.Time{}
	phone.before = func() {
		name := "new name"
		if _, err := svc.UpdateEvent(ctx, kept.ID, EventChange{Title: &name}); err != nil {
			t.Error(err)
		}
		if err := svc.DeleteEvent(ctx, removed.ID); err != nil {
			t.Error(err)
		}
		add("added")
	}
	for _, round := range []string{"during", "after"} {
		if _, err := svc.SyncSource(ctx, id); err != nil {
			t.Fatal(err)
		}
		if got := stored(); got != "added,new name" {
			t.Fatalf("%s: stored %q", round, got)
		}
	}
}

func TestAnUnchangedSyncWritesNoEvents(t *testing.T) {
	svc, _, id, _ := phoneSetup(t)
	ctx, start := context.Background(), time.Now().Add(time.Hour)
	for i := range 5 {
		if _, err := svc.CreateEvent(ctx, id, "", fmt.Sprint(i), "", "", start, start.Add(time.Hour), i%2 == 0, "", time.Time{}); err != nil {
			t.Fatal(err)
		}
	}
	svc.changed = map[string]time.Time{}
	sync := func() (changed int) {
		t.Helper()
		var before, after int
		svc.db.QueryRow(`SELECT total_changes()`).Scan(&before)
		if n, err := svc.SyncSource(ctx, id); err != nil || n != 5 {
			t.Fatal(n, err)
		}
		svc.db.QueryRow(`SELECT total_changes()`).Scan(&after)
		return after - before
	}
	sync()
	// The time of the sync, and the calendar's own name and color.
	if changed := sync(); changed > 2 {
		t.Fatalf("an unchanged sync wrote %d rows", changed)
	}
}

func TestAnotherAddressIsAnotherCalendar(t *testing.T) {
	svc, _, id, stored := phoneSetup(t)
	start := time.Now().AddDate(8, 0, 0)
	if _, err := svc.CreateEvent(context.Background(), id, "", "far away", "", "", start, start.Add(time.Hour), false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	name, other := "Renamed", "https://example.test/other/"
	if err := svc.UpdateSource(id, &name, nil, nil, nil, nil, nil, nil, nil, nil); err != nil || stored() != "far away" {
		t.Fatal(err, stored())
	}
	if err := svc.UpdateSource(id, nil, nil, &other, nil, nil, nil, nil, nil, nil); err != nil || stored() != "" {
		t.Fatal(err, stored())
	}
}
