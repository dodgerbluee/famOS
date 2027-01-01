package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

// The first account brings its timezone. Changing it later works without a
// restart, and what was planned stays at the hour it was planned for.
func TestTheTimezoneChangesWhileRunning(t *testing.T) {
	database, err := db.New(filepath.Join(t.TempDir(), "test.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	app := newApp(ctx, database, &config.Config{SessionSecret: "test", Timezone: "UTC", OllamaURL: "http://127.0.0.1:1"})
	hub := app.hub

	var cookie *http.Cookie
	ask := func(method, path, body string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		app.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("%s %s: %d %s", method, path, rec.Code, rec.Body)
		}
		for _, c := range rec.Result().Cookies() {
			if c.Name == "session" {
				cookie = c
			}
		}
		return rec.Body.String()
	}
	uses := func(zone string) {
		t.Helper()
		if body := ask("GET", "/api/config", "", 200); !strings.Contains(body, `"timezone":"`+zone+`"`) {
			t.Fatalf("want %s: %s", zone, body)
		}
	}
	ask("POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough","timezone":"America/Chicago"}`, 200)
	uses("America/Chicago")

	var source, kid string
	database.QueryRow(`SELECT id FROM calendar_sources`).Scan(&source)
	ask("POST", "/api/calendar/events", fmt.Sprintf(`{"sourceId":%q,"title":"Dinner","startAt":"2027-01-04T18:00","endAt":"2027-01-04T19:00","repeat":"weekly","repeatUntil":"2027-02-01"}`, source), 201)
	ask("POST", "/api/calendar/events", fmt.Sprintf(`{"sourceId":%q,"title":"Trip","startAt":"2027-01-10T00:00","endAt":"2027-01-12T00:00","allDay":true}`, source), 201)
	ask("DELETE", repeatPath(t, ask("GET", "/api/calendar/events?start=2027-01-11&end=2027-01-12", "", 200)), "", 200)
	ask("POST", "/api/tasks", `{"title":"Pay rent","dueDate":"2027-01-31","repeat":"monthly"}`, 201)
	ask("POST", "/api/family", `{"name":"Sam","role":"kid","color":"#fff"}`, 201)
	database.QueryRow(`SELECT id FROM family_members WHERE name = 'Sam'`).Scan(&kid)
	ask("POST", "/api/chore-templates", fmt.Sprintf(`{"title":"Make bed","recurrence":"daily","assignedMembers":[%q]}`, kid), 201)

	plans := func() string {
		var events []struct{ Title, StartAt, EndAt string }
		json.Unmarshal([]byte(ask("GET", "/api/calendar/events?start=2027-01-01&end=2027-03-01", "", 200)), &events)
		var got []string
		for _, e := range events {
			got = append(got, e.Title+" "+e.StartAt[:16]+" "+e.EndAt[:16])
		}
		var tasks []struct{ Title, DueDate string }
		json.Unmarshal([]byte(ask("GET", "/api/tasks", "", 200)), &tasks)
		for _, task := range tasks {
			got = append(got, task.Title+" "+task.DueDate[:16])
		}
		return strings.Join(got, "\n")
	}
	before := plans()
	if strings.Count(before, "T18:00") != 4 || !strings.Contains(before, "Pay rent 2027-01-31T23:59") {
		t.Fatalf("plans:\n%s", before)
	}
	for _, zone := range []string{"Asia/Tokyo", "America/Los_Angeles"} {
		ask("PUT", "/api/settings", fmt.Sprintf(`{"display_timezone":%q}`, zone), 200)
		uses(zone)
		if after := plans(); after != before {
			t.Fatalf("in %s:\n%s\nwant:\n%s", zone, after, before)
		}
		// The chore is still for today, wherever today is.
		loc, _ := time.LoadLocation(zone)
		var due string
		database.QueryRow(`SELECT due_date || '' FROM task_items WHERE title = 'Make bed'`).Scan(&due)
		if at, err := time.Parse(time.RFC3339, due); err != nil || at.In(loc).Format("15:04:05") != "23:59:59" {
			t.Fatalf("chore due %q", due)
		}
	}
	if app.hub != hub {
		t.Fatal("open screens lost their connection")
	}
}

func repeatPath(t *testing.T, list string) string {
	t.Helper()
	var events []struct{ ID, Title string }
	json.Unmarshal([]byte(list), &events)
	for _, e := range events {
		if e.Title == "Dinner" {
			return "/api/calendar/events/" + e.ID + "?repeats=one"
		}
	}
	t.Fatalf("no dinner in %s", list)
	return ""
}

func TestBackupCommand(t *testing.T) {
	cfg := &config.Config{DatabasePath: filepath.Join(t.TempDir(), "home.db")}
	copyTo := filepath.Join(t.TempDir(), "copy.db")
	if err := runCommand(cfg, []string{"backup", copyTo}); err == nil {
		t.Fatal("backed up a database that is not there")
	}
	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	if err := runCommand(cfg, []string{"backup", copyTo}); err != nil {
		t.Fatal(err)
	}
	restored, err := db.New(copyTo)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	var tables int
	if err := restored.QueryRow(`SELECT COUNT(*) FROM sqlite_master WHERE name = 'family_members'`).Scan(&tables); err != nil || tables != 1 {
		t.Fatalf("the copy has %d tables of people: %v", tables, err)
	}
	if err := runCommand(cfg, []string{"restore"}); err == nil {
		t.Fatal("unknown command accepted")
	}
}

func TestWhoWritesABackup(t *testing.T) {
	app := &syscall.Stat_t{Uid: 10001, Gid: 10001}
	for _, c := range []struct {
		name   string
		folder syscall.Stat_t
		mode   os.FileMode
		want   bool
	}{
		{"its own folder", syscall.Stat_t{Uid: 10001}, 0o755, true},
		{"a folder of root", syscall.Stat_t{}, 0o755, false},
		{"a shared folder of root", syscall.Stat_t{}, 0o777, true},
		{"a folder of its group", syscall.Stat_t{Gid: 10001}, 0o775, true},
		{"a folder its group can only read", syscall.Stat_t{Gid: 10001}, 0o755, false},
	} {
		if got := mayWrite(app, &c.folder, c.mode); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
