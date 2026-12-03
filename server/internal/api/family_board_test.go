package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
)

func boardSession(t *testing.T, database *db.DB, familyID, role string) *http.Cookie {
	t.Helper()
	memberID := uuid.NewString()
	if _, err := database.Exec(`INSERT INTO family_members(id, name, role, color, family_id, birthday)
		VALUES (?, ?, ?, '#7c83ff', ?, '2017-11-08')`, memberID, role, role, familyID); err != nil {
		t.Fatal(err)
	}
	token, err := auth.CreateSession(database, "test-secret", memberID, map[bool]string{true: "kiosk", false: "user"}[role == "kiosk"])
	if err != nil {
		t.Fatal(err)
	}
	return &http.Cookie{Name: "session", Value: token}
}

func boardRequest(t *testing.T, router http.Handler, cookie *http.Cookie, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var payload bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&payload).Encode(body); err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, &payload)
	req.Header.Set("Content-Type", "application/json")
	if cookie != nil {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func TestFamilyBoardRequiresAuthAndScopesNotes(t *testing.T) {
	router, database := buildTestRouter(t)
	familyA, familyB := uuid.NewString(), uuid.NewString()
	database.Exec(`INSERT INTO families(id, name) VALUES (?, 'A'), (?, 'B')`, familyA, familyB)
	a := boardSession(t, database, familyA, "parent")
	b := boardSession(t, database, familyB, "parent")

	if got := boardRequest(t, router, nil, http.MethodGet, "/api/notes", nil).Code; got != http.StatusUnauthorized {
		t.Fatalf("anonymous notes status = %d, want 401", got)
	}
	created := boardRequest(t, router, a, http.MethodPost, "/api/notes", map[string]any{
		"title": "Private family note", "content": "hello", "drawing": "[]", "pinned": true,
	})
	if created.Code != http.StatusCreated {
		t.Fatalf("create status = %d: %s", created.Code, created.Body.String())
	}
	var note FamilyNote
	if err := json.Unmarshal(created.Body.Bytes(), &note); err != nil {
		t.Fatal(err)
	}
	ownerList := boardRequest(t, router, a, http.MethodGet, "/api/notes", nil)
	if ownerList.Code != http.StatusOK {
		t.Fatalf("populated list status = %d: %s", ownerList.Code, ownerList.Body.String())
	}
	var ownerNotes []FamilyNote
	if err := json.Unmarshal(ownerList.Body.Bytes(), &ownerNotes); err != nil || len(ownerNotes) != 1 {
		t.Fatalf("populated list = %#v, err=%v", ownerNotes, err)
	}

	otherList := boardRequest(t, router, b, http.MethodGet, "/api/notes", nil)
	if otherList.Code != http.StatusOK {
		t.Fatal(otherList.Code)
	}
	var notes []FamilyNote
	if err := json.Unmarshal(otherList.Body.Bytes(), &notes); err != nil {
		t.Fatal(err)
	}
	if len(notes) != 0 {
		t.Fatalf("other family saw %d notes", len(notes))
	}

	update := boardRequest(t, router, b, http.MethodPut, "/api/notes/"+note.ID, map[string]any{
		"title": "stolen", "drawing": "[]",
	})
	if update.Code != http.StatusNotFound {
		t.Fatalf("cross-family update = %d, want 404", update.Code)
	}
}

func TestCountdownPermissionsAndAutomaticSources(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID := uuid.NewString()
	database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Family')`, familyID)
	kid := boardSession(t, database, familyID, "kid")
	kiosk := boardSession(t, database, familyID, "kiosk")

	createBody := map[string]any{"title": "Vacation", "eventDate": "2099-06-04", "category": "event", "icon": "🏖"}
	if got := boardRequest(t, router, kid, http.MethodPost, "/api/countdowns", createBody).Code; got != http.StatusForbidden {
		t.Fatalf("kid create status = %d, want 403", got)
	}
	if got := boardRequest(t, router, kiosk, http.MethodPost, "/api/countdowns", createBody).Code; got != http.StatusCreated {
		t.Fatalf("kiosk create status = %d, want 201", got)
	}
	prefs := boardRequest(t, router, kiosk, http.MethodPut, "/api/countdowns/preferences/holidays", map[string]any{"enabled": []string{"christmas", "invalid"}})
	if prefs.Code != http.StatusOK {
		t.Fatalf("preferences status = %d: %s", prefs.Code, prefs.Body.String())
	}

	listed := boardRequest(t, router, kid, http.MethodGet, "/api/countdowns", nil)
	if listed.Code != http.StatusOK {
		t.Fatalf("list status = %d: %s", listed.Code, listed.Body.String())
	}
	var response countdownResponse
	if err := json.Unmarshal(listed.Body.Bytes(), &response); err != nil {
		t.Fatal(err)
	}
	seenBirthday, seenHoliday, seenCustom := false, false, false
	for _, item := range response.Countdowns {
		seenBirthday = seenBirthday || item.Category == "birthday"
		seenHoliday = seenHoliday || item.ID == "holiday:christmas"
		seenCustom = seenCustom || item.Title == "Vacation"
	}
	if !seenBirthday || !seenHoliday || !seenCustom {
		t.Fatalf("automatic/custom sources missing: birthday=%v holiday=%v custom=%v", seenBirthday, seenHoliday, seenCustom)
	}
	if len(response.EnabledHoliday) != 1 || response.EnabledHoliday[0] != "christmas" {
		t.Fatalf("enabled holidays = %#v", response.EnabledHoliday)
	}
}

func TestFamilyTimersPersistAndStayFamilyScoped(t *testing.T) {
	router, database := buildTestRouter(t)
	familyA, familyB := uuid.NewString(), uuid.NewString()
	database.Exec(`INSERT INTO families(id, name) VALUES (?, 'A'), (?, 'B')`, familyA, familyB)
	parent := boardSession(t, database, familyA, "parent")
	kid := boardSession(t, database, familyA, "kid")
	other := boardSession(t, database, familyB, "parent")
	body := map[string]any{"title": "Pasta", "icon": "🍝", "durationSeconds": 600}
	if got := boardRequest(t, router, kid, http.MethodPost, "/api/timers", body).Code; got != http.StatusForbidden {
		t.Fatalf("kid timer create status = %d, want 403", got)
	}
	created := boardRequest(t, router, parent, http.MethodPost, "/api/timers", body)
	if created.Code != http.StatusCreated {
		t.Fatalf("timer create status = %d: %s", created.Code, created.Body.String())
	}
	var result map[string]string
	if err := json.Unmarshal(created.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	id := result["id"]
	paused := boardRequest(t, router, parent, http.MethodPut, "/api/timers/"+id, map[string]any{"action": "pause"})
	if paused.Code != http.StatusOK {
		t.Fatalf("timer pause status = %d: %s", paused.Code, paused.Body.String())
	}
	listed := boardRequest(t, router, kid, http.MethodGet, "/api/timers", nil)
	var timers []FamilyTimer
	if listed.Code != http.StatusOK || json.Unmarshal(listed.Body.Bytes(), &timers) != nil || len(timers) != 1 {
		t.Fatalf("family timer list = %d %s", listed.Code, listed.Body.String())
	}
	if timers[0].Status != "paused" || timers[0].RemainingSeconds < 1 {
		t.Fatalf("paused timer = %#v", timers[0])
	}
	otherList := boardRequest(t, router, other, http.MethodGet, "/api/timers", nil)
	var otherTimers []FamilyTimer
	if err := json.Unmarshal(otherList.Body.Bytes(), &otherTimers); err != nil || len(otherTimers) != 0 {
		t.Fatalf("other family timers = %#v, err=%v", otherTimers, err)
	}
}
