package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/gorilla/websocket"
)

// send makes a request without a session, or with the given one.
func send(router http.Handler, method, path, body, session string, headers ...string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if session != "" {
		req.AddCookie(&http.Cookie{Name: "session", Value: session})
	}
	for i := 0; i+1 < len(headers); i += 2 {
		req.Header.Set(headers[i], headers[i+1])
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func sessionOf(rec *httptest.ResponseRecorder) string {
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name == "session" {
			return cookie.Value
		}
	}
	return ""
}

func TestParentsCannotBecomeOrTakeOverAnAdmin(t *testing.T) {
	database, call := household(t)
	expect(t, call("dad", "POST", "/api/family", `{"name":"X","role":"admin","color":"#fff","username":"x","password":"long-enough"}`), 403, "parent adds an admin")
	expect(t, call("dad", "PUT", "/api/family/mom", `{"username":"mine","password":"mine"}`), 403, "parent resets an admin")
	expect(t, call("dad", "DELETE", "/api/family/mom", ""), 403, "parent removes an admin")
	expect(t, call("dad", "POST", "/api/invites", `{"role":"admin"}`), 403, "parent invites an admin")
	expect(t, call("dad", "POST", "/api/invites", `{"role":"kid"}`), 200, "parent invites a kid")
	givePassword(t, database, "mom", momsPassword)
	expect(t, call("mom", "POST", "/api/invites", `{"role":"admin","currentPassword":"moms-own-1"}`), 200, "admin invites an admin")
	var username string
	database.QueryRow(`SELECT username FROM family_members WHERE id = 'mom'`).Scan(&username)
	if username != "mom" {
		t.Fatalf("admin username became %q", username)
	}
}

func TestMemberChangesAreAllOrNothing(t *testing.T) {
	database, call := household(t)
	database.Exec(`UPDATE family_members SET username = 'Mom' WHERE id = 'mom'`)
	givePassword(t, database, "mom", momsPassword)
	expect(t, call("mom", "PUT", "/api/family/sam", `{"name":"  "}`), 400, "blank name")
	expect(t, call("mom", "PUT", "/api/family/sam", `{"name":"Samuel","username":"mom","password":"long-enough","currentPassword":"moms-own-1"}`), 409, "username that differs only by case")
	expect(t, call("mom", "PUT", "/api/family/sam", `{"password":"long-enough","currentPassword":"moms-own-1"}`), 400, "password without a username")
	expect(t, call("mom", "PUT", "/api/family/nobody", `{"name":"X"}`), 404, "unknown person")
	expect(t, call("mom", "POST", "/api/family", `{"name":"Lee","role":"kid","color":"#fff","username":"MOM","password":"long-enough"}`), 409, "kid takes an adult's username")
	var name string
	database.QueryRow(`SELECT name FROM family_members WHERE id = 'sam'`).Scan(&name)
	if name != "Sam" {
		t.Fatalf("a refused change still renamed Sam to %q", name)
	}
	expect(t, call("mom", "PUT", "/api/family/sam", `{"name":" Samuel ","birthday":"2016-02-03"}`), 200, "rename")
	var got FamilyMember
	json.Unmarshal(call("mom", "GET", "/api/family/sam", "").Body.Bytes(), &got)
	if got.Name != "Samuel" || got.Birthday != "2016-02-03" || got.Color != "#fff" || got.CanLogin {
		t.Fatalf("after rename: %+v", got)
	}
}

func TestNewPasswordSignsOutOtherDevices(t *testing.T) {
	router, database := buildTestRouter(t)
	start := send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"Mom","password":"first-one-1"}`, "")
	expect(t, start, 200, "setup")
	expect(t, send(router, "POST", "/api/setup", `{"familyName":"Again","name":"Eve","username":"eve","password":"long-enough"}`, ""), 403, "setup a second time")
	admin := sessionOf(start)

	created := send(router, "POST", "/api/family", `{"name":"Sam","role":"kid","color":"#fff"}`, admin)
	expect(t, created, 201, "add a kid without a login")
	var kid struct{ ID string }
	json.Unmarshal(created.Body.Bytes(), &kid)
	expect(t, send(router, "PUT", "/api/family/"+kid.ID, `{"username":"sam","password":"kid-one","currentPassword":"first-one-1"}`, admin), 200, "give the kid a login")

	login := send(router, "POST", "/api/auth/login", `{"username":"SAM","password":"kid-one"}`, "")
	expect(t, login, 200, "sign in, whatever the case")
	kidSession := sessionOf(login)
	expect(t, send(router, "GET", "/api/auth/me", "", kidSession), 200, "kid session works")
	expect(t, send(router, "PUT", "/api/family/"+kid.ID, `{"password":"kid-two","currentPassword":"first-one-1"}`, admin), 200, "reset the password")
	expect(t, send(router, "GET", "/api/auth/me", "", kidSession), 401, "old device after a reset")

	var adminID string
	database.QueryRow(`SELECT id FROM family_members WHERE role = 'admin'`).Scan(&adminID)
	other := sessionOf(send(router, "POST", "/api/auth/login", `{"username":"mom","password":"first-one-1"}`, ""))
	expect(t, send(router, "PUT", "/api/family/"+adminID, `{"password":"second-one"}`, admin), 403, "change own password without the current one")
	expect(t, send(router, "PUT", "/api/family/"+adminID, `{"password":"second-one","currentPassword":"first-one-1"}`, admin), 200, "change own password")
	expect(t, send(router, "GET", "/api/auth/me", "", admin), 200, "the device that changed it stays signed in")
	expect(t, send(router, "GET", "/api/auth/me", "", other), 401, "the other device")
	expect(t, send(router, "POST", "/api/auth/logout", "", admin), 200, "sign out")
	expect(t, send(router, "GET", "/api/auth/me", "", admin), 401, "after signing out")
}

func TestInviteWorksOnce(t *testing.T) {
	router, database := buildTestRouter(t)
	admin := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	invite := func() (id, token string) {
		var made struct{ ID, Token string }
		json.Unmarshal(send(router, "POST", "/api/invites", `{"role":"kid"}`, admin).Body.Bytes(), &made)
		return made.ID, made.Token
	}
	accept := func(token, username string) *httptest.ResponseRecorder {
		return send(router, "POST", "/api/invites/accept", fmt.Sprintf(`{"token":%q,"name":"Sam","username":%q,"password":"long-enough"}`, token, username), "")
	}
	_, token := invite()
	expect(t, accept(token, "MOM"), 409, "username in use")
	expect(t, accept(token, " "), 400, "blank username")
	joined := accept(token, "sam")
	expect(t, joined, 200, "join")
	expect(t, send(router, "GET", "/api/auth/me", "", sessionOf(joined)), 200, "signed in after joining")
	expect(t, accept(token, "sam2"), 404, "use it twice")
	var accounts int
	database.QueryRow(`SELECT COUNT(*) FROM sanders_cash_accounts`).Scan(&accounts)
	if accounts != 1 {
		t.Fatalf("%d cash accounts, want 1", accounts)
	}

	id, token := invite()
	expect(t, send(router, "DELETE", "/api/invites/"+id, "", admin), 200, "revoke")
	expect(t, accept(token, "late"), 404, "use a revoked invite")
	_, token = invite()
	database.Exec(`UPDATE invite_links SET expires_at = ? WHERE token = ?`, time.Now().Add(-time.Hour), token)
	expect(t, accept(token, "late"), 410, "use an expired invite")
}

func TestGuessingIsLimitedWhateverAddressIsClaimed(t *testing.T) {
	router, _ := buildTestRouter(t)
	send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"right-one"}`, "")
	guess := func(password, claimed string) int {
		return send(router, "POST", "/api/auth/login", fmt.Sprintf(`{"username":"mom","password":%q}`, password), "", "X-Forwarded-For", claimed, "X-Real-IP", claimed).Code
	}
	for i := range 8 {
		if code := guess("wrong", fmt.Sprintf("10.1.1.%d", i)); code != 401 {
			t.Fatalf("guess %d: %d", i, code)
		}
	}
	if code := guess("right", "10.9.9.9"); code != 429 {
		t.Fatalf("a made-up address bought more guesses: %d", code)
	}

	// Behind a local proxy each device counts alone, by the address the proxy added.
	req := httptest.NewRequest("GET", "/", nil)
	req.RemoteAddr = "172.18.0.2:5000"
	req.Header.Set("X-Forwarded-For", "1.2.3.4, 192.168.1.7")
	trusted := []netip.Prefix{netip.MustParsePrefix("172.16.0.0/12")}
	if got := clientIP(req, trusted); got != "192.168.1.7" {
		t.Fatalf("client behind proxy is %q", got)
	}
	// Two proxies in a row: the outer one is trusted too, so its visitor counts.
	req.Header.Set("X-Forwarded-For", "1.2.3.4, 203.0.113.9, 172.18.0.5")
	if got := clientIP(req, trusted); got != "203.0.113.9" {
		t.Fatalf("client behind two proxies is %q", got)
	}
	req.RemoteAddr = "192.168.1.66:5000"
	if got := clientIP(req, trusted); got != "192.168.1.66" {
		t.Fatalf("a device at home passed for %q", got)
	}
}

func TestDashboardAndLiveMessagesFollowPermissions(t *testing.T) {
	database, call := household(t)
	database.Exec(`UPDATE sanders_cash_accounts SET balance = 4321`)
	database.Exec(`INSERT INTO permission_overrides (member_id, permission, allowed) VALUES ('sam', 'sanders_cash.view', 0)`)
	if body := call("robin", "GET", "/api/dashboard", "").Body.String(); !strings.Contains(body, "4321") {
		t.Fatal("robin should see balances")
	}
	if body := call("sam", "GET", "/api/dashboard", "").Body.String(); strings.Contains(body, "4321") {
		t.Fatal("sam may not see cash but the dashboard shows it")
	}
	if auth.MemberMay(database, "sam", "kid", "sanders_cash.view") || !auth.MemberMay(database, "robin", "kid", "sanders_cash.view") {
		t.Fatal("stored permission not used")
	}
}

func TestLiveMessagesSkipPeopleWithoutPermission(t *testing.T) {
	router, database, hub := buildTestRouterWithHub(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id) VALUES ('sam', 'Sam', 'kid', '#fff', 'fam');
		INSERT INTO permission_overrides (member_id, permission, allowed) VALUES ('sam', 'sanders_cash.view', 0)`); err != nil {
		t.Fatal(err)
	}
	token, _ := auth.CreateSession(database, "test-secret", "sam", "user")
	server := httptest.NewServer(router)
	defer server.Close()
	conn, _, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(server.URL, "http")+"/ws",
		http.Header{"Cookie": {"session=" + token}, "Origin": {server.URL}})
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(10 * time.Millisecond):
				hub.Broadcast("sanders_cash_accounts", "private")
				hub.Broadcast("notes_updated", nil)
			}
		}
	}()
	for range 6 {
		_, message, err := conn.ReadMessage()
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(message), "private") {
			t.Fatalf("received %s", message)
		}
	}
}

func TestCorrectingACashEntryMovesTheBalance(t *testing.T) {
	database, call := household(t)
	created := call("dad", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":1000,"type":"earn","reason":"Lawn"}`)
	expect(t, created, 201, "award")
	var entry struct{ ID string }
	json.Unmarshal(created.Body.Bytes(), &entry)
	path := "/api/sanders-cash/transactions/" + entry.ID
	balance := func(want int, what string) {
		t.Helper()
		var got int
		database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE id = 'acc-sam'`).Scan(&got)
		if got != want {
			t.Fatalf("%s: balance %d, want %d", what, got, want)
		}
	}
	expect(t, call("sam", "PUT", path, `{"amount":9999}`), 403, "kid edits")
	expect(t, call("sam", "DELETE", path, ""), 403, "kid deletes")
	expect(t, call("dad", "PUT", path, `{"reason":""}`), 400, "empty reason")
	expect(t, call("dad", "PUT", path, `{"amount":700}`), 200, "correct the amount")
	balance(700, "after the correction")
	expect(t, call("dad", "DELETE", path, ""), 200, "delete")
	balance(0, "after deleting")
	expect(t, call("dad", "DELETE", path, ""), 400, "delete twice")
	balance(0, "after deleting twice")
}

func TestPairingRequestsAreLimited(t *testing.T) {
	router, database := buildTestRouter(t)
	send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, "")
	ask := func(address string) int {
		req := httptest.NewRequest("POST", "/api/kiosks/pending", nil)
		req.RemoteAddr = address + ":1000"
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec.Code
	}
	for i := range 20 {
		if code := ask("192.0.2.1"); code != 200 {
			t.Fatalf("request %d: %d", i, code)
		}
	}
	if code := ask("192.0.2.1"); code != 429 {
		t.Fatalf("request 21: %d", code)
	}
	database.Exec(`UPDATE kiosk_pairing_tokens SET expires_at = ?`, time.Now().Add(-time.Hour))
	if code := ask("192.0.2.2"); code != 200 {
		t.Fatalf("another screen, after the old ones expired: %d", code)
	}
	var left int
	database.QueryRow(`SELECT COUNT(*) FROM kiosk_pairing_tokens`).Scan(&left)
	if left != 1 {
		t.Fatalf("%d requests kept, want 1", left)
	}
}

func TestCalendarSourcesAndEventsOverTheAPI(t *testing.T) {
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260310T150000Z\r\nDTEND:20260310T160000Z\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	}))
	defer feed.Close()
	database, call := household(t)
	expect(t, call("sam", "POST", "/api/calendar/sources", `{"name":"Mine","type":"ics_url","url":"`+feed.URL+`"}`), 403, "kid adds a calendar")
	created := call("mom", "POST", "/api/calendar/sources", `{"name":"School","type":"ics_url","url":"`+feed.URL+`","color":"#fff"}`)
	expect(t, created, 201, "add a calendar")
	var source struct{ ID string }
	json.Unmarshal(created.Body.Bytes(), &source)

	events := func() string {
		return call("sam", "GET", "/api/calendar/events?start=2026-03-01&end=2026-04-01", "").Body.String()
	}
	for deadline := time.Now().Add(5 * time.Second); !strings.Contains(events(), "Dentist"); time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("event never arrived: %s", events())
		}
	}
	var eventID string
	database.QueryRow(`SELECT id FROM calendar_events`).Scan(&eventID)
	expect(t, call("mom", "PUT", "/api/calendar/events/"+eventID, `{"title":"Moved"}`), 409, "edit a read-only calendar")
	expect(t, call("mom", "DELETE", "/api/calendar/events/"+eventID, ""), 409, "delete from a read-only calendar")
	expect(t, call("mom", "PUT", "/api/calendar/events/none", `{"title":"x"}`), 404, "edit an unknown event")
	expect(t, call("mom", "GET", "/api/calendar/events?start=soon", ""), 400, "nonsense date")
	expect(t, call("mom", "POST", "/api/calendar/events", `{"sourceId":"`+source.ID+`","title":"x","startAt":"2026-03-10T10:00","endAt":"2026-03-10T09:00"}`), 400, "ends before it starts")

	expect(t, call("mom", "PUT", "/api/calendar/sources/"+source.ID, `{"active":false}`), 200, "hide the calendar")
	if strings.Contains(events(), "Dentist") {
		t.Fatal("a switched-off calendar still shows its events")
	}
	expect(t, call("mom", "DELETE", "/api/calendar/sources/"+source.ID, ""), 200, "remove the calendar")
}

func TestTheLastAdminStays(t *testing.T) {
	database, call := household(t)
	expect(t, call("mom", "PUT", "/api/family/mom", `{"role":"parent"}`), 400, "the only admin steps down")
	expect(t, call("mom", "DELETE", "/api/family/mom", ""), 400, "the only admin removes themself")
	// Two admins who remove each other at once both pass the first check.
	tx, err := database.Begin()
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE family_members SET role = 'parent' WHERE role = 'admin'`); err != nil {
		t.Fatal(err)
	}
	if err := keepsAnAdmin(tx); err != errLastAdmin {
		t.Fatalf("no admin left: %v", err)
	}
}

func TestMessagesPeopleCanActOn(t *testing.T) {
	_, call := household(t)
	expect(t, call("mom", "POST", "/api/family", "{\"name\":\"A\\u0000B\",\"role\":\"kid\",\"color\":\"#fff\"}"), 400, "a NUL in a name")
	gone := call("mom", "PUT", "/api/chore-templates/nothing", `{"title":"X","icon":"x","recurrence":"daily","assignedMembers":["sam"]}`)
	expect(t, gone, 404, "a chore that is gone")
	if strings.Contains(gone.Body.String(), "sql") {
		t.Fatalf("shows an internal error: %s", gone.Body)
	}
	if status := call("mom", "GET", "/api/cameras/status", "").Body.String(); !strings.Contains(status, `"configured":false`) {
		t.Fatalf("cameras: %s", status)
	}
	expect(t, call("mom", "PUT", "/api/settings", `{"screensaver_style":"fireworks"}`), 400, "unknown screensaver")
}
