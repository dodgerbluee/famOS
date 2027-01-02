package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/google/uuid"
)

func TestChoreCompletionDeadlineAllowsThreeHoursAfterDueDay(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	due := time.Date(2026, time.November, 2, 23, 59, 0, 0, loc)
	got := service.ChoreDeadline(due, loc)
	want := time.Date(2026, time.November, 3, 3, 0, 0, 0, loc)
	if !got.Equal(want) {
		t.Fatalf("deadline = %v, want %v", got, want)
	}
}

func TestKioskCanViewAdultTasksInItsFamily(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID := uuid.New().String()
	kioskID := uuid.New().String()
	adultID := uuid.New().String()
	database.Exec(`INSERT INTO families (id, name) VALUES (?, 'Test')`, familyID)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES (?, 'Kitchen', 'kiosk', '#737f91', ?)`, kioskID, familyID)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES (?, 'Parent', 'parent', '#7c83ff', ?, 0)`, adultID, familyID)

	token, err := auth.CreateSession(database, "test-secret", kioskID, "kiosk")
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/tasks?memberId="+adultID, nil)
	req.AddCookie(&http.Cookie{Name: "session", Value: token})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("kiosk task request returned %d: %s", rec.Code, rec.Body.String())
	}

	createReq := httptest.NewRequest(http.MethodPost, "/api/tasks", strings.NewReader(`{"title":"Not allowed","memberId":"`+adultID+`"}`))
	createReq.Header.Set("Content-Type", "application/json")
	createReq.AddCookie(&http.Cookie{Name: "session", Value: token})
	createRec := httptest.NewRecorder()
	router.ServeHTTP(createRec, createReq)
	if createRec.Code != http.StatusForbidden {
		t.Fatalf("kiosk task creation returned %d, want 403", createRec.Code)
	}
}

func TestTaskMemberMustBelongToSessionFamily(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID := uuid.New().String()
	otherFamilyID := uuid.New().String()
	kioskID := uuid.New().String()
	otherAdultID := uuid.New().String()
	database.Exec(`INSERT INTO families (id, name) VALUES (?, 'Test')`, familyID)
	database.Exec(`INSERT INTO families (id, name) VALUES (?, 'Other')`, otherFamilyID)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES (?, 'Kitchen', 'kiosk', '#737f91', ?)`, kioskID, familyID)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES (?, 'Other Parent', 'parent', '#7c83ff', ?, 0)`, otherAdultID, otherFamilyID)

	token, err := auth.CreateSession(database, "test-secret", kioskID, "kiosk")
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/tasks?memberId="+otherAdultID, nil)
	req.AddCookie(&http.Cookie{Name: "session", Value: token})
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)

	if rec.Code != http.StatusNotFound {
		t.Fatalf("cross-family task request returned %d, want 404", rec.Code)
	}
}

func TestRecurringCompletionStaysVisibleAndCanBeUndone(t *testing.T) {
	router, database := buildTestRouter(t)
	now := time.Now().UTC()
	current := time.Date(now.Year(), now.Month(), now.Day(), 23, 59, 0, 0, now.Location())
	type fixture struct {
		due            time.Time
		days           int
		writes         int
		storedInterval int
	}
	originalKidDue := current.AddDate(0, 0, -2)
	records := map[int]*fixture{41: {due: originalKidDue, days: 1, storedInterval: 1}, 42: {due: current, days: 7, storedInterval: 604800}}
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		task := func(id int) map[string]any {
			record := records[id]
			return map[string]any{
				"id": id, "project_id": id, "title": fmt.Sprintf("Recurring %d", id),
				"due_date": record.due.Format(time.RFC3339), "repeat_after": record.storedInterval, "done": false,
			}
		}
		switch r.URL.Path {
		case "/api/v1/projects/41/tasks":
			writeJSON(w, http.StatusOK, []any{task(41)})
		case "/api/v1/projects/42/tasks":
			writeJSON(w, http.StatusOK, []any{task(42)})
		case "/api/v1/tasks/41", "/api/v1/tasks/42":
			id, _ := strconv.Atoi(filepath.Base(r.URL.Path))
			record := records[id]
			if r.Method == http.MethodPost {
				var update struct {
					Done        bool   `json:"done"`
					DueDate     string `json:"due_date"`
					RepeatAfter int    `json:"repeat_after"`
				}
				if err := json.NewDecoder(r.Body).Decode(&update); err != nil || update.RepeatAfter != record.days*86400 {
					t.Errorf("write must preserve recurrence: %+v, %v", update, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				record.writes++
				if update.Done && record.storedInterval != record.days*86400 {
					t.Error("repeat interval must be repaired before completing the chore")
				}
				record.storedInterval = update.RepeatAfter
				if update.Done {
					for {
						record.due = record.due.AddDate(0, 0, record.days)
						if record.due.After(current) {
							break
						}
					}
				} else {
					record.due, _ = time.Parse(time.RFC3339, update.DueDate)
				}
			}
			writeJSON(w, http.StatusOK, task(id))
		default:
			writeJSON(w, http.StatusOK, []any{})
		}
	}))
	defer upstream.Close()

	familyID, adminID, kidID := uuid.New().String(), uuid.New().String(), uuid.New().String()
	for _, entry := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO app_settings (key, value) VALUES ('vikunja_url', ?), ('vikunja_api_key', '"key"')`, []any{strconv.Quote(upstream.URL)}},
		{`INSERT INTO families (id, name) VALUES (?, 'Test')`, []any{familyID}},
		{`INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES (?, 'Child', 'kid', '#123456', ?, 41), (?, 'Adult', 'admin', '#123456', ?, 42)`, []any{kidID, familyID, adminID, familyID}},
	} {
		if _, err := database.Exec(entry.sql, entry.args...); err != nil {
			t.Fatal(err)
		}
	}
	token, err := auth.CreateSession(database, "test-secret", adminID, "user")
	if err != nil {
		t.Fatal(err)
	}
	request := func(method, path string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		req.AddCookie(&http.Cookie{Name: "session", Value: token})
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		if res.Code != want {
			t.Fatalf("%s %s returned %d: %s", method, path, res.Code, res.Body.String())
		}
		return res.Body.String()
	}
	choresBefore := request(http.MethodGet, "/api/chore-templates", http.StatusOK)
	if !strings.Contains(choresBefore, `"vikunjaTaskId":41,"done":false`) {
		t.Fatalf("missed daily chore should still have a new occurrence today: %s", choresBefore)
	}
	for _, id := range []int{41, 42} {
		path := fmt.Sprintf("/api/tasks/%d", id)
		request(http.MethodPost, path+"/complete", http.StatusOK)
		request(http.MethodPost, path+"/complete", http.StatusOK)
	}
	chores := request(http.MethodGet, "/api/chore-templates", http.StatusOK)
	if !strings.Contains(chores, `"vikunjaTaskId":41,"done":true`) {
		t.Fatalf("completed chore missing: %s", chores)
	}
	tomorrow := current.AddDate(0, 0, 1).Format(time.DateOnly)
	preview := request(http.MethodGet, "/api/chore-templates?date="+tomorrow, http.StatusOK)
	if !strings.Contains(preview, `"vikunjaTaskId":41,"done":false`) {
		t.Fatalf("next chore missing: %s", preview)
	}
	adult := request(http.MethodGet, "/api/tasks", http.StatusOK)
	if !strings.Contains(adult, `"done":true,"doneOn":"`+current.Format(time.DateOnly)+`","recurring":true`) {
		t.Fatalf("adult occurrence missing: %s", adult)
	}
	for _, id := range []int{41, 42} {
		path := fmt.Sprintf("/api/tasks/%d/uncomplete", id)
		request(http.MethodPost, path, http.StatusOK)
		request(http.MethodPost, path, http.StatusOK)
		originalDue := current
		wantWrites := 2
		if id == 41 {
			originalDue = originalKidDue
			wantWrites = 3 // Repair, complete, undo.
		}
		if !records[id].due.Equal(originalDue) || records[id].writes != wantWrites {
			t.Fatalf("task %d was not restored exactly once: %+v", id, records[id])
		}
	}
	chores = request(http.MethodGet, "/api/chore-templates", http.StatusOK)
	if !strings.Contains(chores, `"vikunjaTaskId":41,"done":false`) {
		t.Fatalf("undone chore missing: %s", chores)
	}
}
