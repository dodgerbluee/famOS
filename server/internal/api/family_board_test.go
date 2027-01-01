package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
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

func TestFamilyBoardRequiresAuthAndKeepsNotesPrivate(t *testing.T) {
	router, database := buildTestRouter(t)
	familyA, familyB := uuid.NewString(), uuid.NewString()
	database.Exec(`INSERT INTO families(id, name) VALUES (?, 'A'), (?, 'B')`, familyA, familyB)
	a := boardSession(t, database, familyA, "parent")
	b := boardSession(t, database, familyB, "parent")
	sameFamily := boardSession(t, database, familyA, "parent")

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

	token, err := auth.CreateSession(database, "test-secret", note.CreatedBy, "user")
	if err != nil {
		t.Fatal(err)
	}
	secondDevice := &http.Cookie{Name: "session", Value: token}
	secondList := boardRequest(t, router, secondDevice, http.MethodGet, "/api/notes", nil)
	var synced []FamilyNote
	if secondList.Code != http.StatusOK || json.Unmarshal(secondList.Body.Bytes(), &synced) != nil || len(synced) != 1 || synced[0].ID != note.ID || synced[0].Title != note.Title {
		t.Fatalf("same account on second device did not find the saved note: %d %s", secondList.Code, secondList.Body.String())
	}

	for _, viewer := range []*http.Cookie{b, sameFamily} {
		list := boardRequest(t, router, viewer, http.MethodGet, "/api/notes", nil)
		var notes []FamilyNote
		if list.Code != http.StatusOK || json.Unmarshal(list.Body.Bytes(), &notes) != nil || len(notes) != 0 {
			t.Fatalf("non-owner list = %d %s", list.Code, list.Body.String())
		}
		update := boardRequest(t, router, viewer, http.MethodPut, "/api/notes/"+note.ID, map[string]any{
			"title": "stolen", "content": "[]",
		})
		if update.Code != http.StatusNotFound {
			t.Fatalf("non-owner update = %d, want 404", update.Code)
		}
		remove := boardRequest(t, router, viewer, http.MethodDelete, "/api/notes/"+note.ID, nil)
		if remove.Code != http.StatusNotFound {
			t.Fatalf("non-owner delete = %d, want 404", remove.Code)
		}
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
	prefs := boardRequest(t, router, kiosk, http.MethodPut, "/api/countdowns/preferences/holidays", map[string]any{"enabled": []string{"christmas"}})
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

func TestCalendarMilestonesFollowCalendarChanges(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID := uuid.NewString()
	if _, err := database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Family')`, familyID); err != nil {
		t.Fatal(err)
	}
	session := boardSession(t, database, familyID, "parent")
	if _, err := database.Exec(`INSERT INTO calendar_sources(id, name, type, url, color)
		VALUES ('source', 'Family Calendar', 'local', '', '#59d8ff')`); err != nil {
		t.Fatal(err)
	}

	upcoming := time.Now().UTC().AddDate(0, 1, 0)
	putEvent := func(id, title string, start time.Time, recurrence string) {
		t.Helper()
		start = time.Date(start.Year(), start.Month(), start.Day(), 0, 0, 0, 0, time.UTC)
		if _, err := database.Exec(`INSERT INTO calendar_events
			(id, source_id, external_id, title, start_at, end_at, all_day, recurrence_rule)
			VALUES (?, 'source', ?, ?, ?, ?, TRUE, ?)
			ON CONFLICT (id) DO UPDATE SET title = excluded.title`,
			id, id, title, start.Format(time.RFC3339), start.AddDate(0, 0, 1).Format(time.RFC3339), recurrence); err != nil {
			t.Fatal(err)
		}
	}
	list := func() map[string]Countdown {
		t.Helper()
		response := boardRequest(t, router, session, http.MethodGet, "/api/countdowns", nil)
		var payload countdownResponse
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &payload) != nil {
			t.Fatalf("GET countdowns: %d %s", response.Code, response.Body.String())
		}
		result := make(map[string]Countdown)
		for _, item := range payload.Countdowns {
			if item.CalendarEventID != "" {
				result[item.Title] = item
			}
		}
		return result
	}

	born := strconv.Itoa(upcoming.Year() - 5)
	putEvent("birthday", "Alexander's birthday ("+born+")", upcoming.AddDate(-5, 0, 0), "FREQ=YEARLY")
	putEvent("ordinary", "Dentist", upcoming, "")
	birthday := list()
	if item := birthday["Alexander's 5th Birthday!"]; len(birthday) != 1 || !item.Automatic || item.Category != "birthday" || item.EventDate != upcoming.Format("2006-01-02") {
		t.Fatalf("calendar birthdays = %+v", birthday)
	}

	putEvent("anniversary", "Wedding ANNIVERSARY ("+strconv.Itoa(upcoming.Year()-11)+")", upcoming, "")
	putEvent("birthday", "Family gathering", upcoming.AddDate(-5, 0, 0), "FREQ=YEARLY")
	putEvent("no-year", "Mia's Birthday", upcoming, "")
	updated := list()
	if item := updated["Wedding 11th Anniversary!"]; len(updated) != 2 || item.Category != "anniversary" || updated["Mia's Birthday"].Category != "birthday" {
		t.Fatalf("updated milestones = %+v", updated)
	}
}

func TestFederalHolidayObservedDates(t *testing.T) {
	cases := []struct{ holiday, now, want string }{
		{"new-year", "2027-12-30", "2027-12-31"},
		{"new-year", "2027-12-31", "2027-12-31"},
		{"july-fourth", "2027-07-03", "2027-07-05"},
		{"juneteenth", "2027-06-13", "2027-06-18"},
		{"memorial-day", "2027-05-01", "2027-05-31"},
		{"mlk-day", "2027-01-01", "2027-01-18"},
		{"presidents-day", "2027-01-01", "2027-02-15"},
		{"labor-day", "2027-01-01", "2027-09-06"},
		{"columbus-day", "2027-01-01", "2027-10-11"},
		{"veterans-day", "2027-01-01", "2027-11-11"},
		{"thanksgiving", "2027-01-01", "2027-11-25"},
		{"halloween", "2027-01-01", "2027-10-31"},
		{"christmas", "2027-12-01", "2027-12-24"},
	}
	for _, test := range cases {
		now, err := dateOnly(test.now, time.UTC)
		if err != nil {
			t.Fatal(err)
		}
		if result, ok := holidayCountdown(test.holiday, now, time.UTC); !ok || result.EventDate != test.want {
			t.Errorf("%s after %s = %s, want %s", test.holiday, test.now, result.EventDate, test.want)
		}
	}
}

func TestKidParticipationPersistsIndependently(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID, otherFamilyID, kidID := uuid.NewString(), uuid.NewString(), uuid.NewString()
	if _, err := database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Home'), (?, 'Other')`, familyID, otherFamilyID); err != nil {
		t.Fatal(err)
	}
	admin := boardSession(t, database, familyID, "admin")
	other := boardSession(t, database, otherFamilyID, "admin")
	if _, err := database.Exec(`INSERT INTO family_members (id, name, role, color, family_id)
		VALUES (?, 'Child', 'kid', '#7c83ff', ?)`, kidID, familyID); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES (?, ?, 450)`, uuid.NewString(), kidID); err != nil {
		t.Fatal(err)
	}
	memberPath := "/api/family/" + kidID
	update := func(cookie *http.Cookie, fields map[string]bool) *httptest.ResponseRecorder {
		return boardRequest(t, router, cookie, http.MethodPut, memberPath+"/participation", fields)
	}
	if rec := update(other, map[string]bool{"cashEnabled": false}); rec.Code != http.StatusNotFound {
		t.Fatalf("other family update status: %d", rec.Code)
	}
	var member FamilyMember
	rec := update(admin, map[string]bool{"cashEnabled": false})
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &member) != nil || member.CashEnabled || !member.ChoresEnabled {
		t.Fatalf("disable Cash: %d %s", rec.Code, rec.Body)
	}
	if rec := boardRequest(t, router, admin, http.MethodGet, "/api/sanders-cash/accounts/"+kidID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("paused account status: %d", rec.Code)
	}
	rec = update(admin, map[string]bool{"cashEnabled": true, "choresEnabled": false})
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &member) != nil || !member.CashEnabled || member.ChoresEnabled {
		t.Fatalf("restore Cash and disable chores: %d %s", rec.Code, rec.Body)
	}
	var account struct{ Balance int }
	rec = boardRequest(t, router, admin, http.MethodGet, "/api/sanders-cash/accounts/"+kidID, nil)
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &account) != nil || account.Balance != 450 {
		t.Fatalf("restored account balance: %d %s", rec.Code, rec.Body)
	}
}

func TestHolidayPhotoIsFamilyScopedAndSurvivesDisablingHoliday(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID, otherFamilyID := uuid.NewString(), uuid.NewString()
	if _, err := database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Home'), (?, 'Other')`, familyID, otherFamilyID); err != nil {
		t.Fatal(err)
	}
	owner := boardSession(t, database, familyID, "admin")
	other := boardSession(t, database, otherFamilyID, "admin")
	const root = "/api/countdowns/preferences/holidays"
	const photoURL = "/api/uploads/11111111-1111-4111-8111-111111111111.jpg"
	setPhoto := func(value string) {
		t.Helper()
		rec := boardRequest(t, router, owner, http.MethodPut, root+"/christmas/photo", map[string]string{"photoUrl": value})
		if rec.Code != http.StatusOK {
			t.Fatalf("set photo: %d %s", rec.Code, rec.Body)
		}
	}
	get := func(cookie *http.Cookie) countdownResponse {
		t.Helper()
		rec := boardRequest(t, router, cookie, http.MethodGet, "/api/countdowns", nil)
		var body countdownResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &body) != nil {
			t.Fatalf("get countdowns: %d %s", rec.Code, rec.Body)
		}
		return body
	}
	setPhoto(photoURL)
	if get(owner).HolidayPhotos["christmas"] != photoURL || get(other).HolidayPhotos["christmas"] != "" {
		t.Fatal("holiday photo did not remain scoped to the family")
	}
	for _, keys := range [][]string{{}, {"christmas"}} {
		rec := boardRequest(t, router, owner, http.MethodPut, root, map[string][]string{"enabled": keys})
		if rec.Code != http.StatusOK {
			t.Fatalf("set enabled holidays: %d", rec.Code)
		}
		if get(owner).HolidayPhotos["christmas"] != photoURL {
			t.Fatal("changing enabled holidays wiped the photo")
		}
	}
	found := false
	for _, item := range get(owner).Countdowns {
		if item.ID == "holiday:christmas" {
			found = item.BannerURL == photoURL && len(item.Avatars) == 0
		}
	}
	if !found {
		t.Fatal("Christmas countdown did not get the selected photo")
	}
	setPhoto("")
	if get(owner).HolidayPhotos["christmas"] != "" {
		t.Fatal("removed photo still returned")
	}
}
