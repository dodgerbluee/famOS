package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

func newLocalTasks(t *testing.T) (*VikunjaService, *db.DB) {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	return NewVikunjaService(database, loc), database
}

func must[T any](t *testing.T) func(T, error) T {
	return func(value T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
}

func TestTasksWorkWithoutVikunja(t *testing.T) {
	svc, _ := newLocalTasks(t)
	ctx := context.Background()
	id := must[int64](t)
	sam, robin := id(svc.CreateProject(ctx, "Sam", 0)), id(svc.CreateProject(ctx, "Robin", 0))
	if sam == robin || !svc.KeptHere(sam) || !svc.KeptHere(robin) {
		t.Fatalf("lists %d and %d", sam, robin)
	}
	due := time.Now().Add(-time.Hour).Format(time.RFC3339)
	once := id(svc.CreateTask(ctx, CreateTaskParams{ProjectID: sam, Title: "Pack", DueDate: due, Labels: []string{"template:x"}}))
	daily := id(svc.CreateTask(ctx, CreateTaskParams{ProjectID: sam, Title: "Bed", DueDate: due, RepeatAfter: 86400}))
	if _, err := svc.CreateTask(ctx, CreateTaskParams{ProjectID: sam + 99, Title: "Nowhere"}); err == nil {
		t.Fatal("added a task to a list that does not exist")
	}

	task := func(id int64) VikunjaTask { t.Helper(); return *must[*VikunjaTask](t)(svc.GetTask(ctx, id)) }
	if got := task(once); got.Title != "Pack" || got.DueDate != due || len(got.Labels) != 1 || got.Labels[0] != "template:x" || got.Done {
		t.Fatalf("saved task: %+v", got)
	}
	done := must[VikunjaTask](t)(svc.SetTaskDone(ctx, task(once), true, task(once).Schedule()))
	if !done.Done || done.DoneAt == "" {
		t.Fatalf("finished task: %+v", done)
	}
	if finished, err := svc.GetCompletedTasks(ctx, sam); err != nil || len(finished) != 1 || finished[0].ID != once {
		t.Fatalf("finished list: %+v %v", finished, err)
	}
	if again := must[VikunjaTask](t)(svc.SetTaskDone(ctx, done, false, done.Schedule())); again.Done || again.DoneAt != "" {
		t.Fatalf("reopened task: %+v", again)
	}

	next := must[VikunjaTask](t)(svc.SetTaskDone(ctx, task(daily), true, task(daily).Schedule()))
	if nextDue, err := time.Parse(time.RFC3339, next.DueDate); next.Done || err != nil || !nextDue.After(time.Now()) {
		t.Fatalf("repeating task after finishing: %+v", next)
	}
	empty := ""
	if err := svc.EditTask(ctx, once, "Pack bags", &empty, nil); err != nil || task(once).Title != "Pack bags" || task(once).DueDate != "" {
		t.Fatalf("edit: %v %+v", err, task(once))
	}
	if status, err := svc.GetTasks(ctx); err != nil || status.Total != 2 || status.Tasks[0].ProjectName != "Sam" {
		t.Fatalf("household summary: %+v %v", status, err)
	}
	if err := svc.DeleteTask(ctx, once); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetTask(ctx, once); err == nil {
		t.Fatal("a deleted task is still there")
	}
	if err := svc.DeleteProject(ctx, sam); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.GetTask(ctx, daily); err == nil {
		t.Fatal("a removed person's tasks are still there")
	}
}

func TestRepeatsKeepTheirDayAndTime(t *testing.T) {
	loc, _ := time.LoadLocation("America/Chicago")
	const day = 86400
	for _, test := range []struct {
		name, from, want string
		after            int64
		mode, steps, day int
	}{
		{"over the spring clock change", "2026-03-07 23:59:59", "2026-03-08 23:59:59", day, 0, 1, 0},
		{"weekly over the autumn change", "2026-10-28 23:59:59", "2026-11-04 23:59:59", 7 * day, 0, 1, 0},
		{"monthly into a short month", "2026-01-31 23:59:59", "2026-02-28 23:59:59", 0, 1, 1, 0},
		{"monthly over the year end", "2026-11-30 08:00:00", "2027-02-28 08:00:00", 0, 1, 3, 0},
		{"back to the 31st after February", "2026-02-28 23:59:59", "2026-03-31 23:59:59", 0, 1, 1, 31},
		{"every six hours", "2026-06-01 06:00:00", "2026-06-01 18:00:00", 6 * 3600, 0, 2, 0},
	} {
		from, _ := time.ParseInLocation(time.DateTime, test.from, loc)
		if got := repeatedDate(from, test.after, test.mode, test.steps, test.day).Format(time.DateTime); got != test.want {
			t.Errorf("%s: %s, want %s", test.name, got, test.want)
		}
	}
}

func TestMonthlyTaskRemembersItsDay(t *testing.T) {
	store := &taskStore{loc: time.UTC}
	for _, test := range []struct {
		due          string
		before, want int
	}{
		{"2026-01-31T23:59:59Z", 0, 31},
		{"2026-02-28T23:59:59Z", 31, 31},
		{"2026-02-15T23:59:59Z", 31, 15},
		{"", 31, 0},
	} {
		if got := store.monthDay(test.due, test.before); got != test.want {
			t.Errorf("due %q after day %d: %d, want %d", test.due, test.before, got, test.want)
		}
	}
}

func TestConnectingVikunjaBringsTasksAlong(t *testing.T) {
	svc, database := newLocalTasks(t)
	ctx := context.Background()
	id := must[int64](t)
	list := id(svc.CreateProject(ctx, "Sam", 0))
	open := id(svc.CreateTask(ctx, CreateTaskParams{ProjectID: list, Title: "Bed", RepeatAfter: 86400, Labels: []string{"template:bed"}}))
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('f', 'F');
		INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES ('sam', 'Sam', 'kid', '#fff', 'f', ?);
		INSERT INTO chore_templates (id, title) VALUES ('bed', 'Bed');
		INSERT INTO chore_template_tasks VALUES ('bed', 'sam', ?);
		INSERT INTO chore_occurrence_completions (member_id, task_id, date_key) VALUES ('sam', ?, '2026-01-02')`, list, open, open); err != nil {
		t.Fatal(err)
	}

	fail := true
	var made []map[string]any
	removed := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		json.NewDecoder(r.Body).Decode(&body)
		switch {
		case r.Method == http.MethodDelete:
			removed = true
		case r.URL.Path == "/api/v1/projects":
			fmt.Fprint(w, `{"id":7}`)
			return
		case fail:
			w.WriteHeader(http.StatusInternalServerError)
		default:
			made = append(made, body)
			fmt.Fprint(w, `{"id":70}`)
			return
		}
		fmt.Fprint(w, `{}`)
	}))
	defer server.Close()
	if _, err := database.Exec(`INSERT INTO app_settings (key, value) VALUES ('vikunja_url', ?), ('vikunja_api_key', '"k"')`, `"`+server.URL+`"`); err != nil {
		t.Fatal(err)
	}
	links := func() (project, task, history int64) {
		database.QueryRow(`SELECT vikunja_project_id FROM family_members WHERE id = 'sam'`).Scan(&project)
		database.QueryRow(`SELECT vikunja_task_id FROM chore_template_tasks`).Scan(&task)
		database.QueryRow(`SELECT task_id FROM chore_occurrence_completions`).Scan(&history)
		return
	}

	if err := svc.MoveToVikunja(ctx, "sam", "Sam", list, 1); err == nil || !removed {
		t.Fatalf("a failed move: %v, half-made project removed: %v", err, removed)
	}
	if project, task, history := links(); project != list || task != open || history != open {
		t.Fatalf("a failed move changed links: %d %d %d", project, task, history)
	}
	fail = false
	if err := svc.MoveToVikunja(ctx, "sam", "Sam", list, 1); err != nil {
		t.Fatal(err)
	}
	if project, task, history := links(); project != 7 || task != 70 || history != 70 {
		t.Fatalf("after moving: project %d, chore %d, history %d", project, task, history)
	}
	if len(made) != 1 || made[0]["title"] != "Bed" || made[0]["repeat_after"] != float64(86400) {
		t.Fatalf("copied tasks: %v", made)
	}
}
