package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

// household signs in one session per role and returns a request helper.
func household(t *testing.T) (*db.DB, func(who, method, path, body string) *httptest.ResponseRecorder) {
	t.Helper()
	router, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id) VALUES
			('mom', 'Mom', 'admin', '#fff', 'fam'), ('dad', 'Dad', 'parent', '#fff', 'fam'),
			('sam', 'Sam', 'kid', '#fff', 'fam'), ('robin', 'Robin', 'kid', '#fff', 'fam'), ('wall', 'Wall', 'kiosk', '#fff', 'fam');
		INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES ('acc-sam', 'sam', 0), ('acc-robin', 'robin', 0);`); err != nil {
		t.Fatal(err)
	}
	tokens := map[string]string{}
	for _, id := range []string{"mom", "dad", "sam", "robin", "wall"} {
		kind := "user"
		if id == "wall" {
			kind = "kiosk"
		}
		token, err := auth.CreateSession(database, "test-secret", id, kind)
		if err != nil {
			t.Fatal(err)
		}
		tokens[id] = token
	}
	return database, func(who, method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: "session", Value: tokens[who]})
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
}

// momsPassword is for what an admin confirms with their own password.
const momsPassword = "moms-own-1"

func givePassword(t *testing.T, database *db.DB, who, password string) {
	t.Helper()
	hash, err := auth.HashPassword(password)
	if err == nil {
		_, err = database.Exec(`UPDATE family_members SET username = CASE WHEN COALESCE(username, '') = '' THEN id ELSE username END, password_hash = ? WHERE id = ?`, hash, who)
	}
	if err != nil {
		t.Fatal(err)
	}
}

func expect(t *testing.T, rec *httptest.ResponseRecorder, code int, what string) {
	t.Helper()
	if rec.Code != code {
		t.Fatalf("%s: got %d %s, want %d", what, rec.Code, rec.Body, code)
	}
}

func TestRewardRequestFlowByRole(t *testing.T) {
	database, call := household(t)
	expect(t, call("dad", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":1000,"type":"earn","reason":"Birthday"}`), 201, "award")
	expect(t, call("sam", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":1000,"type":"earn","reason":"Me"}`), 403, "kid awards own cash")
	expect(t, call("mom", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":-5000,"type":"earn","reason":"Oops"}`), 400, "negative earn")

	created := call("mom", "POST", "/api/rewards", `{"name":"Ice cream","cost":400}`)
	expect(t, created, 201, "create reward")
	var reward struct{ ID string }
	json.Unmarshal(created.Body.Bytes(), &reward)
	ask := func(who, kid, extra string) *httptest.ResponseRecorder {
		return call(who, "POST", "/api/rewards/redeem", fmt.Sprintf(`{"rewardId":%q,"memberId":%q%s}`, reward.ID, kid, extra))
	}
	expect(t, ask("robin", "sam", ""), 403, "ask as a sibling")
	requested := ask("sam", "sam", `,"approve":true`)
	expect(t, requested, 201, "ask")
	var redemption struct{ ID, Status string }
	json.Unmarshal(requested.Body.Bytes(), &redemption)
	if redemption.Status != "pending" {
		t.Fatalf("a kid approved their own request: %+v", redemption)
	}
	expect(t, ask("sam", "sam", ""), 400, "ask twice while waiting")
	expect(t, call("sam", "PUT", "/api/rewards/redemptions/"+redemption.ID, `{"status":"approved"}`), 403, "kid approves")
	expect(t, call("wall", "PUT", "/api/rewards/redemptions/"+redemption.ID, `{"status":"approved"}`), 403, "kiosk approves")
	expect(t, call("dad", "PUT", "/api/rewards/redemptions/"+redemption.ID, `{"status":"approved"}`), 200, "approve")
	expect(t, call("dad", "PUT", "/api/rewards/redemptions/"+redemption.ID, `{"status":"approved"}`), 400, "approve again")
	var balance int
	database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE id = 'acc-sam'`).Scan(&balance)
	if balance != 600 {
		t.Fatalf("balance %d, want 600", balance)
	}

	goal := `{"memberId":"sam","name":"Bike","emoji":"🚲","target":9000}`
	expect(t, call("robin", "POST", "/api/sanders-cash/goals", goal), 403, "goal for a sibling")
	expect(t, call("sam", "POST", "/api/sanders-cash/goals", goal), 201, "own goal")

	// Removing the adult who gave and approved must not be blocked, and keeps the history.
	expect(t, call("mom", "DELETE", "/api/family/dad", ""), 200, "remove the adult who awarded")
	var kept int
	database.QueryRow(`SELECT COUNT(*) FROM sanders_cash_transactions WHERE account_id = 'acc-sam'`).Scan(&kept)
	if kept != 2 {
		t.Fatalf("%d transactions kept, want 2", kept)
	}
}

func TestSecretsStayOnTheServer(t *testing.T) {
	database, call := household(t)
	for _, key := range []string{"vikunja_api_key", "seerr_api_key", "frigate_password", "frigate_proxy_secret", "mqtt_password"} {
		database.Exec(`INSERT INTO app_settings (key, value) VALUES (?, '"s3cret-value"')`, key)
	}
	for _, who := range []string{"mom", "sam", "wall"} {
		for _, path := range []string{"/api/settings", "/api/dashboard"} {
			if rec := call(who, "GET", path, ""); rec.Code != 200 || strings.Contains(rec.Body.String(), "s3cret-value") {
				t.Errorf("%s GET %s: %d, leaks a secret: %v", who, path, rec.Code, strings.Contains(rec.Body.String(), "s3cret-value"))
			}
		}
	}
	expect(t, call("mom", "PUT", "/api/settings", `{"vikunja_api_key":"********"}`), 200, "save a masked form")
	var stored string
	database.QueryRow(`SELECT value FROM app_settings WHERE key = 'vikunja_api_key'`).Scan(&stored)
	if !strings.Contains(stored, "s3cret-value") {
		t.Fatalf("saving the mask replaced the real key with %s", stored)
	}
}

func TestReadsFollowViewPermissions(t *testing.T) {
	_, call := household(t)
	expect(t, call("sam", "GET", "/api/cameras", ""), 403, "kid cameras")
	expect(t, call("sam", "GET", "/api/tasks", ""), 403, "kid reads adult tasks")
	expect(t, call("sam", "DELETE", "/api/tasks/4", ""), 403, "kid deletes a task")
	expect(t, call("wall", "GET", "/api/sanders-cash/goals", ""), 200, "kiosk goals")
}

func TestWhoMayCheckOff(t *testing.T) {
	user := func(id, role string, off ...string) *auth.UserInfo {
		u := &auth.UserInfo{MemberID: id, Role: role, Overrides: map[string]bool{}}
		for _, permission := range off {
			u.Overrides[permission] = false
		}
		return u
	}
	for _, c := range []struct {
		who         *auth.UserInfo
		owner, role string
		want        bool
	}{
		{user("sam", "kid"), "sam", "kid", true},
		{user("sam", "kid"), "robin", "kid", false},
		{user("sam", "kid"), "mom", "admin", false},
		{user("wall", "kiosk"), "sam", "kid", true},
		{user("wall", "kiosk"), "mom", "admin", true},
		{user("wall", "kiosk", "tasks.complete"), "mom", "admin", false},
		{user("dad", "parent"), "sam", "kid", true},
		{user("sam", "kid", "chores.complete"), "sam", "kid", false},
	} {
		if got := canCheckOff(c.who, c.owner, c.role); got != c.want {
			t.Errorf("%s (%s) checks off %s: %v, want %v", c.who.MemberID, c.who.Role, c.owner, got, c.want)
		}
	}
}

func TestRepeatedBadLoginsAreSlowedDown(t *testing.T) {
	router, _ := buildTestRouter(t)
	last := 0
	for range 12 {
		req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"mom","password":"guess"}`))
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		last = rec.Code
	}
	if last != http.StatusTooManyRequests {
		t.Fatalf("the twelfth wrong password got %d, want 429", last)
	}
}

func TestABurstOfGuessesCountsLikeOneByOne(t *testing.T) {
	router, _ := buildTestRouter(t)
	var checked atomic.Int32
	var wait sync.WaitGroup
	for range 40 {
		wait.Go(func() {
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(`{"username":"mom","password":"guess"}`)))
			if rec.Code != http.StatusTooManyRequests {
				checked.Add(1)
			}
		})
	}
	wait.Wait()
	if checked.Load() != 8 {
		t.Fatalf("%d passwords were compared in one burst, want 8", checked.Load())
	}
}

func TestAdminAdjustsWhatOnePersonMayDo(t *testing.T) {
	database, call := household(t)
	path := "/api/family/sam/permissions"
	allow := func(permission string, allowed bool) string {
		return fmt.Sprintf(`{"permission":%q,"allowed":%v}`, permission, allowed)
	}
	expect(t, call("sam", "GET", "/api/cameras/status", ""), 403, "kid sees cameras by default")
	expect(t, call("dad", "PUT", path, allow("cameras.view", true)), 403, "parent changes permissions")
	expect(t, call("sam", "PUT", path, allow("cameras.view", true)), 403, "kid changes own permissions")
	expect(t, call("mom", "PUT", path, allow("family.manage", true)), 400, "grant a role permission")
	expect(t, call("mom", "PUT", "/api/family/mom/permissions", allow("chores.view", false)), 400, "limit an admin")
	expect(t, call("mom", "PUT", path, allow("cameras.view", true)), 200, "allow cameras")
	if rec := call("sam", "GET", "/api/cameras/status", ""); rec.Code == 403 {
		t.Fatal("cameras still refused after an admin allowed them")
	}
	if rec := call("robin", "GET", "/api/cameras/status", ""); rec.Code != 403 {
		t.Fatalf("a sibling got the same permission: %d", rec.Code)
	}
	if rec := call("mom", "GET", path, ""); !strings.Contains(rec.Body.String(), `"permission":"cameras.view","allowed":true,"default":false`) {
		t.Fatalf("list does not show the change: %s", rec.Body)
	}
	expect(t, call("mom", "PUT", path, allow("cameras.view", false)), 200, "back to normal")
	var left int
	database.QueryRow(`SELECT COUNT(*) FROM permission_overrides`).Scan(&left)
	if left != 0 {
		t.Fatalf("%d leftover exceptions, want none", left)
	}
}
