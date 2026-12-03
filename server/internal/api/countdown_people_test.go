package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestCountdownPeopleScopeAndRecurringAvatars(t *testing.T) {
	router, database := buildTestRouter(t)
	familyID, otherFamilyID := uuid.NewString(), uuid.NewString()
	if _, err := database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Family'), (?, 'Other')`, familyID, otherFamilyID); err != nil {
		t.Fatal(err)
	}
	owner := boardSession(t, database, familyID, "parent")
	other := boardSession(t, database, otherFamilyID, "parent")
	kiosk := boardSession(t, database, familyID, "kiosk")
	memberID, otherMemberID := uuid.NewString(), uuid.NewString()
	const householdPhoto = "/api/uploads/11111111-1111-4111-8111-111111111111.jpg"
	const rosePhoto = "/api/uploads/22222222-2222-4222-8222-222222222222.jpg"
	if _, err := database.Exec(`INSERT INTO family_members(id, name, role, color, family_id, avatar_url)
		VALUES (?, 'Sam Rivera', 'kid', '#123456', ?, ?), (?, 'Other person', 'kid', '#123456', ?, ?)`,
		memberID, familyID, householdPhoto, otherMemberID, otherFamilyID, rosePhoto); err != nil {
		t.Fatal(err)
	}

	const path = "/api/friends-and-family"
	rose := map[string]any{"name": "Rose Park", "nicknames": []string{"Rosie", " rosie "}, "photoUrl": rosePhoto}
	created := boardRequest(t, router, owner, http.MethodPost, path, rose)
	var saved struct{ ID string }
	if created.Code != http.StatusCreated || json.Unmarshal(created.Body.Bytes(), &saved) != nil || saved.ID == "" {
		t.Fatalf("create person: %d %s", created.Code, created.Body.String())
	}
	if rec := boardRequest(t, router, kiosk, http.MethodGet, path, nil); rec.Code != http.StatusForbidden {
		t.Fatalf("kiosk directory status = %d, want 403", rec.Code)
	}
	if rec := boardRequest(t, router, other, http.MethodDelete, path+"/"+saved.ID, nil); rec.Code != http.StatusNotFound {
		t.Fatalf("cross-family delete status = %d, want 404", rec.Code)
	}
	if rec := boardRequest(t, router, owner, http.MethodPost, path, map[string]string{"name": "Other", "memberId": otherMemberID}); rec.Code != http.StatusBadRequest {
		t.Fatalf("cross-family link status = %d, want 400", rec.Code)
	}
	if rec := boardRequest(t, router, owner, http.MethodPost, path, map[string]any{"name": "Sam Rivera", "memberId": memberID, "nicknames": []string{"Sammy"}}); rec.Code != http.StatusCreated {
		t.Fatalf("link household member: %d %s", rec.Code, rec.Body.String())
	}
	rec := boardRequest(t, router, owner, http.MethodGet, path, nil)
	var people []countdownPerson
	if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &people) != nil || len(people) != 2 || len(people[0].Nicknames) != 1 || people[1].MemberAvatarURL != householdPhoto {
		t.Fatalf("directory response: %d %s", rec.Code, rec.Body.String())
	}

	if _, err := database.Exec(`INSERT INTO calendar_sources(id, name, type, url, color) VALUES ('photos', 'Family', 'local', '', '#59d8ff')`); err != nil {
		t.Fatal(err)
	}
	date := time.Now().UTC().AddDate(-1, 1, 0)
	start := time.Date(date.Year(), date.Month(), date.Day(), 0, 0, 0, 0, time.UTC)
	for id, title := range map[string]string{
		"anniversary": "Rosie & Sammy's anniversary (2001)",
		"substring":   "Rosietta's Birthday",
	} {
		if _, err := database.Exec(`INSERT INTO calendar_events
			(id, source_id, external_id, title, start_at, end_at, all_day, recurrence_rule)
			VALUES (?, 'photos', ?, ?, ?, ?, TRUE, 'FREQ=YEARLY')`,
			id, id, title, start.Format(time.RFC3339), start.AddDate(0, 0, 1).Format(time.RFC3339)); err != nil {
			t.Fatal(err)
		}
	}
	list := func(cookie *http.Cookie) map[string][]CountdownAvatar {
		t.Helper()
		response := boardRequest(t, router, cookie, http.MethodGet, "/api/countdowns", nil)
		var payload countdownResponse
		if response.Code != http.StatusOK || json.Unmarshal(response.Body.Bytes(), &payload) != nil {
			t.Fatalf("countdowns: %d %s", response.Code, response.Body.String())
		}
		found := map[string][]CountdownAvatar{}
		for _, countdown := range payload.Countdowns {
			if countdown.CalendarEventID != "" {
				found[countdown.Category] = countdown.Avatars
			}
		}
		return found
	}
	photos := list(kiosk)
	anniversaryPhotos := photos["anniversary"]
	if len(anniversaryPhotos) != 2 || anniversaryPhotos[0].PhotoURL != rosePhoto || anniversaryPhotos[1].PhotoURL != householdPhoto {
		t.Fatalf("recurring anniversary photos = %+v", anniversaryPhotos)
	}
	if len(photos["birthday"]) != 0 || len(list(other)["anniversary"]) != 0 {
		t.Fatal("a substring or another family's title matched a photo")
	}
	if rec := boardRequest(t, router, owner, http.MethodPost, path, map[string]any{"name": "Other Rose", "nicknames": []string{"Rosie"}, "photoUrl": householdPhoto}); rec.Code != http.StatusCreated {
		t.Fatalf("add conflicting nickname: %d %s", rec.Code, rec.Body.String())
	}
	if avatars := list(owner)["anniversary"]; len(avatars) != 1 || avatars[0].Name != "Sam Rivera" {
		t.Fatalf("ambiguous nickname selected a photo: %+v", avatars)
	}
	if rec := boardRequest(t, router, owner, http.MethodDelete, path+"/"+saved.ID, nil); rec.Code != http.StatusOK {
		t.Fatalf("remove person: %d %s", rec.Code, rec.Body.String())
	}
	if avatars := list(owner)["anniversary"]; len(avatars) != 2 || avatars[0].Name != "Other Rose" {
		t.Fatalf("recurring countdown did not update after removal: %+v", avatars)
	}
}

func TestCountdownAvatarsIgnoreHolidaysAndStandaloneOrdinals(t *testing.T) {
	_, database := buildTestRouter(t)
	familyID := uuid.NewString()
	if _, err := database.Exec(`INSERT INTO families(id, name) VALUES (?, 'Family')`, familyID); err != nil {
		t.Fatal(err)
	}
	for _, person := range []struct{ name, nicknames, photo string }{
		{"Alexander", `["3rd","Alex"]`, "/alexander.jpg"},
		{"Paloma", `[]`, "/paloma.jpg"},
		{"Martin Luther King", `["King"]`, "/king.jpg"},
	} {
		if _, err := database.Exec(`INSERT INTO countdown_people(id, family_id, name, nicknames, photo_url)
			VALUES (?, ?, ?, ?, ?)`, uuid.NewString(), familyID, person.name, person.nicknames, person.photo); err != nil {
			t.Fatal(err)
		}
	}
	items := []Countdown{
		{Title: "Paloma's 3rd Birthday!", Category: "birthday"},
		{Title: "Alex's birthday", Category: "birthday"},
		{Title: "Martin Luther King Jr. Day", Category: "holiday"},
		{Title: "3rd’s Birthday", Category: "birthday"},
	}
	(&FamilyBoardHandler{db: database}).attachCountdownAvatars(familyID, items)
	if got := items[0].Avatars; len(got) != 1 || got[0].Name != "Paloma" {
		t.Fatalf("Paloma's birthday matched the wrong people: %+v", got)
	}
	if got := items[1].Avatars; len(got) != 1 || got[0].Name != "Alexander" {
		t.Fatalf("expected Alexander's regular nickname to match: %+v", got)
	}
	if len(items[2].Avatars) != 0 {
		t.Fatal("a holiday matched a person")
	}
	if got := items[3].Avatars; len(got) != 1 || got[0].Name != "Alexander" {
		t.Fatalf("expected Alexander's explicit possessive nickname to match: %+v", got)
	}
}
