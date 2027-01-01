package api

import (
	"encoding/json"
	"fmt"
	"github.com/dodgerbluee/famOS/server/internal/auth"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestImpossibleInputIsRefused(t *testing.T) {
	_, call := household(t)
	tomorrow := time.Now().UTC().AddDate(0, 0, 2).Format(time.DateOnly)
	cash := func(rest string) string { return `{"accountId":"acc-sam","type":"earn","reason":"x",` + rest + `}` }
	chore := func(rest string) string { return `{"title":"Bed","assignedMembers":["sam"],` + rest + `}` }
	for _, test := range []struct{ method, path, body string }{
		{"POST", "/api/sanders-cash/transactions", cash(`"amount":9000000000000000000`)},
		{"POST", "/api/sanders-cash/transactions", cash(`"amount":100,"date":"` + tomorrow + `"`)},
		{"POST", "/api/tasks", `{"title":"   "}`},
		{"POST", "/api/tasks", `{"title":"` + strings.Repeat("a", 251) + `"}`},
		{"POST", "/api/tasks", `{"title":"Milk","dueDate":"31/02/2027"}`},
		{"POST", "/api/chore-templates", chore(`"rewardAmount":-50`)},
		{"POST", "/api/chore-templates", chore(`"recurrence":"hourly"`)},
		{"POST", "/api/chore-templates", `{"title":"Bed","assignedMembers":["nobody"]}`},
		{"PUT", "/api/family/sam", `{"birthday":"junk"}`},
		{"PUT", "/api/family/sam", `{"color":"red;x"}`},
		{"POST", "/api/rewards", `{"name":"  ","cost":100}`},
		{"PUT", "/api/rewards/any", `{"cost":1000000000000000}`},
		{"POST", "/api/calendar/sources", `{"name":"X","type":"ics_url","url":"javascript:x","color":"#ffffff"}`},
		{"POST", "/api/calendar/events", `{"sourceId":"x","title":"` + strings.Repeat("a", 251) + `","startAt":"2027-01-01T10:00"}`},
		{"POST", "/api/calendar/events", `{"sourceId":"x","title":"Old","startAt":"0001-01-01T10:00"}`},
		{"POST", "/api/tasks", `{"title":"Milk","dueDate":"0001-01-01"}`},
		{"PUT", "/api/settings", `{"family_name":" "}`},
		{"PUT", "/api/settings", `{"screensaver_timeout":"abc"}`},
		{"PUT", "/api/settings", `{"made_up":"1"}`},
		{"PUT", "/api/family/sam", `{"birthday":"` + tomorrow + `"}`},
	} {
		if rec := call("mom", test.method, test.path, test.body); rec.Code != http.StatusBadRequest {
			t.Errorf("%s %s %.80s: %d %s", test.method, test.path, test.body, rec.Code, rec.Body)
		}
	}
}

func TestOnlyOneSetupWins(t *testing.T) {
	router, database := buildTestRouter(t)
	var wait sync.WaitGroup
	for i := range 4 {
		wait.Go(func() {
			send(router, "POST", "/api/setup", fmt.Sprintf(`{"familyName":"F","name":"P","username":"p%d","password":"long-enough"}`, i), "")
		})
	}
	wait.Wait()
	var families, people int
	database.QueryRow(`SELECT (SELECT COUNT(*) FROM families), (SELECT COUNT(*) FROM family_members)`).Scan(&families, &people)
	if families != 1 || people != 1 {
		t.Fatalf("%d families and %d people after four setups at once", families, people)
	}
}

func TestOneOfTwoSavesOfTheSameNoteWins(t *testing.T) {
	_, call := household(t)
	var note struct{ ID, UpdatedAt string }
	json.Unmarshal(call("mom", "POST", "/api/notes", `{"title":"A","content":"one"}`).Body.Bytes(), &note)
	time.Sleep(5 * time.Millisecond)
	codes := make(chan int, 5)
	for range 5 {
		go func() {
			codes <- call("mom", "PUT", "/api/notes/"+note.ID, fmt.Sprintf(`{"title":"A","content":"two","updatedAt":%q}`, note.UpdatedAt)).Code
		}()
	}
	saved := 0
	for range 5 {
		if <-codes == http.StatusOK {
			saved++
		}
	}
	if saved != 1 {
		t.Fatalf("%d saves of the same version were accepted", saved)
	}
}

func TestPrivateNotesGoWithThePerson(t *testing.T) {
	_, call := household(t)
	expect(t, call("dad", "POST", "/api/notes", `{"title":"Secret","content":"surprise"}`), 201, "write a note")
	expect(t, call("mom", "DELETE", "/api/family/dad", ""), 200, "remove dad")
	if notes := call("mom", "GET", "/api/notes", "").Body.String(); strings.Contains(notes, "surprise") {
		t.Fatalf("mom can read it: %s", notes)
	}
}

func TestRoles(t *testing.T) {
	database, call := household(t)
	expect(t, call("dad", "PUT", "/api/family/dad", `{"role":"admin"}`), 403, "a parent promoting themselves")
	expect(t, call("mom", "PUT", "/api/family/sam", `{"role":"admin"}`), 400, "a kid as admin")
	expect(t, call("mom", "PUT", "/api/family/mom", `{"role":"parent"}`), 400, "the admin stepping down")
	givePassword(t, database, "mom", momsPassword)
	expect(t, call("mom", "PUT", "/api/family/dad", `{"role":"admin","currentPassword":"moms-own-1"}`), 200, "promoting a parent")
	expect(t, call("dad", "GET", "/api/auth/me", ""), 401, "a device from before the new role")
	token, err := auth.CreateSession(database, "test-secret", "dad", "user")
	if err != nil {
		t.Fatal(err)
	}
	router, _ := routerFor(database)
	expect(t, send(router, "PUT", "/api/family/mom", `{"role":"parent"}`, token), 200, "the new admin in charge")
}

func TestGuessingDoesNotLockOutAKnownDevice(t *testing.T) {
	router, _ := buildTestRouter(t)
	send(router, "POST", "/api/setup", `{"familyName":"F","name":"Mom","username":"mom","password":"long-enough"}`, "")
	login := func(address, password string, cookies []*http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(fmt.Sprintf(`{"username":"mom","password":%q}`, password)))
		req.RemoteAddr = address + ":5000"
		for _, cookie := range cookies {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	known := login("10.0.0.2", "long-enough", nil).Result().Cookies()
	for i := range 30 {
		login(fmt.Sprintf("10.0.1.%d", i), "guess", nil)
	}
	expect(t, login("10.0.0.3", "long-enough", nil), 429, "an unknown device during the guessing")
	expect(t, login("10.0.0.2", "long-enough", known), 200, "the owner's own device")
	for range 8 {
		login("10.0.0.2", "guess", known)
	}
	expect(t, login("10.0.0.9", "long-enough", known), 429, "guessing on a known device")
}

func TestMenuKnowsWhatIsConnected(t *testing.T) {
	_, call := household(t)
	connected := func() map[string]bool {
		var config struct{ Connected map[string]bool }
		body := call("sam", "GET", "/api/config", "").Body
		json.Unmarshal(body.Bytes(), &config)
		return config.Connected
	}
	for name, on := range connected() {
		if on {
			t.Errorf("%s is connected in a new household", name)
		}
	}
	expect(t, call("mom", "PUT", "/api/settings", `{"frigate_url":"http://10.0.0.5:5000","gatus_url":"http://127.0.0.1:1"}`), 200, "connect")
	if got := connected(); !got["cameras"] || !got["homelab"] || got["music"] {
		t.Errorf("connected: %v", got)
	}
	if body := call("sam", "GET", "/api/gatus/status", "").Body.String(); strings.Contains(body, "127.0.0.1") {
		t.Errorf("a kid sees the address: %s", body)
	}
}

func TestKioskShowsWhenItWasLastSeen(t *testing.T) {
	database, call := household(t)
	database.Exec(`UPDATE sessions SET session_type = 'kiosk' WHERE member_id = 'wall'`)
	call("wall", "GET", "/api/config", "")
	var kiosks []struct{ LastSeenAt string }
	json.Unmarshal(call("mom", "GET", "/api/kiosks", "").Body.Bytes(), &kiosks)
	if len(kiosks) != 1 {
		t.Fatalf("kiosks: %+v", kiosks)
	}
	if seen, err := time.Parse(time.RFC3339, kiosks[0].LastSeenAt); err != nil || time.Since(seen) > time.Minute {
		t.Fatalf("last seen %q: %v", kiosks[0].LastSeenAt, err)
	}
}

func TestChangingSomethingThatIsGone(t *testing.T) {
	_, call := household(t)
	expect(t, call("mom", "DELETE", "/api/rewards/gone", ""), 404, "reward")
	expect(t, call("mom", "PUT", "/api/calendar/sources/gone", `{"name":"X"}`), 404, "calendar")
	expect(t, call("mom", "DELETE", "/api/calendar/sources/gone", ""), 404, "calendar")
}

func TestUsingHorizonKeepsYouSignedIn(t *testing.T) {
	router, database := buildTestRouter(t)
	cookie := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"F","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	if again := send(router, "GET", "/api/config", "", cookie); len(again.Result().Cookies()) != 0 {
		t.Fatal("a new session was renewed at once")
	}
	database.Exec(`UPDATE sessions SET expires_at = ?`, time.Now().Add(48*time.Hour))
	renewed := send(router, "GET", "/api/config", "", cookie).Result().Cookies()
	var expires time.Time
	database.QueryRow(`SELECT expires_at FROM sessions`).Scan(&expires)
	if len(renewed) != 1 || renewed[0].MaxAge != 30*24*60*60 || time.Until(expires) < 29*24*time.Hour {
		t.Fatalf("cookies %v, session until %v", renewed, expires)
	}
}

func TestTimesTheClocksSkipMoveForward(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	for given, want := range map[string]string{
		"2027-03-14T02:30":          "2027-03-14T03:30",
		"2027-03-14T01:30":          "2027-03-14T01:30",
		"2027-07-01T09:00":          "2027-07-01T09:00",
		"2027-07-01T09:00:00-05:00": "2027-07-01T09:00",
	} {
		at, err := timeInput(given, loc)
		if got := at.In(loc).Format("2006-01-02T15:04"); err != nil || got != want {
			t.Errorf("%s: got %s, %v", given, got, err)
		}
	}
}
