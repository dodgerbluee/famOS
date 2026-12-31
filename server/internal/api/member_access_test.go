package api

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/sandershome/server/internal/auth"
)

func TestInvitesEndWithTheRightToSendThem(t *testing.T) {
	database, call := household(t)
	invite := func(who, role string) string {
		t.Helper()
		// Changing what someone may do signs them out, so theirs are put in directly.
		token := who + role + fmt.Sprint(time.Now().UnixNano())
		if _, err := database.Exec(`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES (?1, ?1, 'fam', ?2, ?3, ?4)`,
			token, role, who, time.Now().Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		return token
	}
	accept := func(token, username string) int {
		return call("", "POST", "/api/invites/accept", `{"token":"`+token+`","name":"New","username":"`+username+`","password":"long-enough"}`).Code
	}
	unused := func(who string) (count int) {
		database.QueryRow(`SELECT COUNT(*) FROM invite_links WHERE created_by = ? AND used_at IS NULL`, who).Scan(&count)
		return count
	}
	expect(t, call("mom", "PUT", "/api/family/dad", `{"role":"admin"}`), 200, "promote")

	used, demoted := invite("dad", "kid"), invite("dad", "admin")
	kept := invite("mom", "kid")
	if code := accept(used, "one"); code != 200 {
		t.Fatalf("accept: %d", code)
	}
	expect(t, call("mom", "PUT", "/api/family/dad", `{"role":"parent"}`), 200, "demote")
	if code := accept(demoted, "two"); code != 404 || unused("dad") != 0 {
		t.Fatalf("invite of someone demoted: %d, %d left", code, unused("dad"))
	}

	disabled := invite("dad", "kid")
	expect(t, call("mom", "PUT", "/api/family/dad", `{"disabled":true}`), 200, "disable")
	if code := accept(disabled, "three"); code != 404 || unused("dad") != 0 {
		t.Fatalf("invite of someone turned off: %d, %d left", code, unused("dad"))
	}
	// One that was left from before this rule.
	database.Exec(`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES ('old', 'old', 'fam', 'kid', 'dad', ?)`, time.Now().Add(time.Hour))
	if code := accept("old", "four"); code != 404 {
		t.Fatalf("older invite of someone turned off: %d", code)
	}

	expect(t, call("mom", "PUT", "/api/family/dad", `{"disabled":false}`), 200, "enable")
	database.Exec(`UPDATE invite_links SET token = 'removed' WHERE id = 'old'`)
	expect(t, call("mom", "DELETE", "/api/family/dad", ""), 200, "remove")
	if code := accept("removed", "five"); code != 404 || unused("mom") != 1 {
		t.Fatalf("invite of someone removed: %d, %d with mom", code, unused("mom"))
	}
	if code := accept(kept, "six"); code != 200 {
		t.Fatalf("someone else's invite: %d", code)
	}
}

func TestPeopleWhoOnlyUseSingleSignOnCanBeManaged(t *testing.T) {
	database, call := household(t)
	database.Exec(`UPDATE family_members SET username = 'dad', email = 'dad@example.com', oauth_provider = 'home', oauth_provider_id = 'sub' WHERE id = 'dad'`)
	if body := call("mom", "GET", "/api/family/dad", "").Body.String(); !strings.Contains(body, `"singleSignOn":true`) || !strings.Contains(body, `"disabled":false`) || !strings.Contains(body, "dad@example.com") {
		t.Fatalf("an admin sees %s", body)
	}
	for _, path := range []string{"/api/family", "/api/family/dad"} {
		if body := call("sam", "GET", path, "").Body.String(); strings.Contains(body, "singleSignOn") || strings.Contains(body, "dad@example.com") || strings.Contains(body, `"disabled"`) {
			t.Fatalf("a kid sees %s", body)
		}
	}
	expect(t, call("mom", "PUT", "/api/family/dad", `{"name":"Papa","username":"dad"}`), 200, "edit without a password")
	expect(t, call("mom", "PUT", "/api/family/dad", `{"username":"papa"}`), 200, "another username, still with single sign-on")
	expect(t, call("mom", "PUT", "/api/family/dad", `{"disabled":true}`), 200, "turn off")
	expect(t, call("dad", "GET", "/api/auth/me", ""), 401, "after being turned off")

	expect(t, call("mom", "PUT", "/api/family/sam", `{"username":"sam"}`), 400, "a username without a password")
	expect(t, call("mom", "PUT", "/api/family/sam", `{"username":"sam","password":"1234"}`), 200, "both")
	database.Exec(`UPDATE family_members SET username = 'robin' WHERE id = 'robin'`)
	expect(t, call("mom", "PUT", "/api/family/robin", `{"username":"robin","name":"Robin R"}`), 200, "a username from before stays")
}

func TestOwnEmailNeedsThePassword(t *testing.T) {
	database, call := household(t)
	hash, _ := auth.HashPassword("right-one-1")
	database.Exec(`UPDATE family_members SET username = 'dad', password_hash = ?, email = 'dad@example.com' WHERE id = 'dad'`, hash)
	expect(t, call("dad", "PUT", "/api/family/dad", `{"email":"new@example.com"}`), 403, "without it")
	expect(t, call("dad", "PUT", "/api/family/dad", `{"name":"Papa","email":"dad@example.com"}`), 200, "same email")
	expect(t, call("dad", "PUT", "/api/family/dad", `{"email":"new@example.com","currentPassword":"right-one-1"}`), 200, "with it")
	var email string
	if database.QueryRow(`SELECT email FROM family_members WHERE id = 'dad'`).Scan(&email); email != "new@example.com" {
		t.Fatalf("email is %q", email)
	}
}
