package service

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestSyncKeepsEventsWhenTheFeedIsBroken(t *testing.T) {
	event := func(uid string) string {
		return "BEGIN:VEVENT\r\nUID:" + uid + "\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260310T150000Z\r\nDTEND:20260310T160000Z\r\nSUMMARY:" + uid + "\r\nEND:VEVENT\r\n"
	}
	calendar := func(events string) string {
		return "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\n" + events + "END:VCALENDAR\r\n"
	}
	body, asked := calendar(event("a")+event("b")), 0
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked++
		fmt.Fprint(w, body)
	}))
	defer feed.Close()

	svc, database, _ := setupCalendarTest(t)
	id := insertSource(t, database)
	database.Exec(`UPDATE calendar_sources SET url = ?, sync_interval_min = 60 WHERE id = ?`, feed.URL, id)
	stored := func() (n int) {
		database.QueryRow(`SELECT COUNT(*) FROM calendar_events`).Scan(&n)
		return n
	}
	sync := func(name, feedBody string, wantError bool, want int) {
		t.Helper()
		body = feedBody
		_, err := svc.SyncSource(context.Background(), id)
		if (err != nil) != wantError || stored() != want {
			t.Fatalf("%s: error %v, %d events stored, want %d", name, err, stored(), want)
		}
	}
	sync("first sync", body, false, 2)
	sync("sign-in page", "<html>Please sign in</html>", true, 2)
	sync("empty answer", "", true, 2)
	sync("cut-off download", calendar(event("a") + event("b"))[:190], true, 2)
	sync("one event removed", calendar(event("a")), false, 1)
	sync("emptied on purpose", calendar(""), false, 0)

	asked = 0
	if got := svc.SyncDueSources(context.Background()); len(got) != 1 || asked != 1 {
		t.Fatalf("first check: %d synced, %d asked", len(got), asked)
	}
	if got := svc.SyncDueSources(context.Background()); len(got) != 0 {
		t.Fatal("asked again before its hour had passed")
	}
	svc.attempts[id] = time.Now().Add(-time.Hour)
	if got := svc.SyncDueSources(context.Background()); len(got) != 1 {
		t.Fatal("not asked after its hour had passed")
	}
	database.Exec(`UPDATE calendar_sources SET active = 0`)
	if got := svc.SyncAllSources(context.Background()); len(got) != 0 {
		t.Fatal("asked a switched-off calendar")
	}
}

func TestAddedEventsOnASubscribedCalendarCanBeChanged(t *testing.T) {
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now().UTC().Add(time.Hour).Format("20060102T150405Z")
		fmt.Fprint(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:theirs\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:"+start+"\r\nSUMMARY:theirs\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	}))
	defer feed.Close()
	svc, database, _ := setupCalendarTest(t)
	ctx := context.Background()
	id := insertSource(t, database)
	database.Exec(`UPDATE calendar_sources SET url = ? WHERE id = ?`, feed.URL, id)
	if _, err := svc.SyncSource(ctx, id); err != nil {
		t.Fatal(err)
	}
	start := time.Now().Add(2 * time.Hour)
	if _, err := svc.CreateEvent(ctx, id, "", "ours", "", "", start, start.Add(time.Hour), false, "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	events, err := svc.GetEvents(time.Now(), time.Now().Add(24*time.Hour))
	if err != nil || len(events) != 2 {
		t.Fatalf("%d events, %v", len(events), err)
	}
	for _, event := range events {
		if event.Editable != (event.Title == "ours") {
			t.Fatalf("%s: editable %v", event.Title, event.Editable)
		}
		if err := svc.DeleteEvent(ctx, event.ID); (err == nil) != event.Editable {
			t.Fatalf("delete %s: %v", event.Title, err)
		}
	}
	if _, err := svc.CreateEvent(ctx, id, "", "odd", "", "", start, start, false, "hourly", time.Time{}); err == nil {
		t.Fatal("accepted an unknown repeat")
	}
}

func TestAFailedSyncDoesNotTellTheAddress(t *testing.T) {
	failed := &url.Error{Op: "Get", URL: "https://example.com/private-abc/basic.ics", Err: errors.New("no such host")}
	err := withoutAddress(fmt.Errorf("fetch ICS: %w", failed))
	if strings.Contains(err.Error(), "private-abc") || strings.Contains(SyncProblem(err), "example.com") {
		t.Fatalf("%v / %s", err, SyncProblem(err))
	}
}

func TestACalendarThatFailsSaysSoUntilItWorksAgain(t *testing.T) {
	svc, database, _ := setupCalendarTest(t)
	broken := true
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if broken {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		io.WriteString(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//x//y//EN\r\nEND:VCALENDAR\r\n")
	}))
	defer server.Close()
	id := insertSource(t, database)
	if _, err := database.Exec(`UPDATE calendar_sources SET url = ? WHERE id = ?`, server.URL, id); err != nil {
		t.Fatal(err)
	}
	problem := func() string {
		sources, err := svc.ListSources()
		if err != nil || len(sources) != 1 {
			t.Fatalf("%d sources, %v", len(sources), err)
		}
		return sources[0].LastError
	}
	if _, err := svc.SyncSource(context.Background(), id); err == nil || problem() == "" {
		t.Errorf("a failed sync left no trace: %v", err)
	}
	broken = false
	if _, err := svc.SyncSource(context.Background(), id); err != nil || problem() != "" {
		t.Errorf("after it works again: %v, %q", err, problem())
	}
}
