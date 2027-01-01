package api

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"golang.org/x/crypto/bcrypt"
)

func TestOwnAccount(t *testing.T) {
	router, database := buildTestRouter(t)
	mom := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"T","name":"Mom","username":"mom","password":"first-one-1"}`, ""))
	expect(t, send(router, "POST", "/api/family", `{"name":"Dad","role":"parent","color":"#fff","username":"dad","password":"dads-word-1"}`, mom), 201, "add dad")
	expect(t, send(router, "POST", "/api/family", `{"name":"Sam","role":"kid","color":"#fff","username":"sam","password":"kids"}`, mom), 201, "add sam")
	signIn := func(who, password string) string {
		return sessionOf(send(router, "POST", "/api/auth/login", `{"username":"`+who+`","password":"`+password+`"}`, ""))
	}
	dad, sam := signIn("dad", "dads-word-1"), signIn("sam", "kids")

	for _, path := range []string{"/api/account", "/api/account/export", "/api/admin/users", "/api/admin/logs", "/api/admin/sign-in"} {
		expect(t, send(router, "GET", path, "", sam), 403, "kid reads "+path)
	}
	for _, path := range []string{"/api/admin/users", "/api/admin/logs", "/api/admin/sign-in"} {
		expect(t, send(router, "GET", path, "", dad), 403, "parent reads "+path)
		expect(t, send(router, "GET", path, "", mom), 200, "admin reads "+path)
	}

	other := signIn("dad", "dads-word-1")
	var info accountInfo
	json.Unmarshal(send(router, "GET", "/api/account", "", dad).Body.Bytes(), &info)
	if info.Name != "Dad" || !info.HasPassword || info.OtherDevices != 1 || info.SignedInUntil.IsZero() {
		t.Fatalf("account: %+v", info)
	}
	expect(t, send(router, "POST", "/api/account/sign-out-others", "", dad), 200, "sign out the others")
	expect(t, send(router, "GET", "/api/auth/me", "", other), 401, "the other device")

	send(router, "POST", "/api/notes", `{"title":"Mine","content":"hidden plan"}`, dad)
	if body := send(router, "GET", "/api/account/export", "", dad).Body.String(); !strings.Contains(body, "hidden plan") || strings.Contains(body, "argon2") {
		t.Fatalf("export: %s", body)
	}
	expect(t, send(router, "POST", "/api/account/disconnect", `{"provider":"gone","currentPassword":"dads-word-1"}`, dad), 200, "disconnect")
	expect(t, send(router, "POST", "/api/account/delete", `{"currentPassword":"first-one-1"}`, mom), 409, "the only admin leaves")
	expect(t, send(router, "POST", "/api/account/delete", `{"currentPassword":"wrong"}`, dad), 403, "delete with a wrong password")
	expect(t, send(router, "POST", "/api/account/delete", `{"currentPassword":"dads-word-1"}`, dad), 200, "delete")
	expect(t, send(router, "GET", "/api/auth/me", "", dad), 401, "after deleting")

	var samID, momID string
	database.QueryRow(`SELECT id FROM family_members WHERE username = 'sam'`).Scan(&samID)
	database.QueryRow(`SELECT id FROM family_members WHERE username = 'mom'`).Scan(&momID)
	expect(t, send(router, "PUT", "/api/family/"+momID, `{"disabled":true}`, mom), 400, "turn off your own account")
	expect(t, send(router, "PUT", "/api/family/"+samID, `{"disabled":true,"email":"nope"}`, mom), 400, "bad email")
	expect(t, send(router, "PUT", "/api/family/"+samID, `{"disabled":true}`, mom), 200, "turn off sam")
	expect(t, send(router, "GET", "/api/auth/me", "", sam), 401, "sam's device")
	if signIn("sam", "kids") != "" {
		t.Fatal("a disabled account signed in")
	}
	expect(t, send(router, "PUT", "/api/family/"+samID, `{"disabled":false}`, mom), 200, "turn on sam")
	if signIn("sam", "kids") == "" {
		t.Fatal("an enabled account cannot sign in")
	}
	if err := auth.ResetPassword(database, "MOM", "from-the-server"); err != nil || signIn("mom", "from-the-server") == "" {
		t.Fatalf("reset from the command line: %v", err)
	}
	expect(t, send(router, "GET", "/api/auth/me", "", mom), 401, "devices from before the reset")
}

func TestOlderPasswordsKeepWorking(t *testing.T) {
	router, database := buildTestRouter(t)
	send(router, "POST", "/api/setup", `{"familyName":"T","name":"Mom","username":"mom","password":"first-one-1"}`, "")
	old, _ := bcrypt.GenerateFromPassword([]byte("short-1"), bcrypt.MinCost)
	database.Exec(`UPDATE family_members SET password_hash = ?`, string(old))
	for range 2 {
		expect(t, send(router, "POST", "/api/auth/login", `{"username":"mom","password":"short-1"}`, ""), 200, "sign in")
		var hash string
		database.QueryRow(`SELECT password_hash FROM family_members`).Scan(&hash)
		if !strings.HasPrefix(hash, "$argon2id$") {
			t.Fatalf("stored as %s", hash)
		}
	}
	expect(t, send(router, "POST", "/api/auth/login", `{"username":"mom","password":"short-2"}`, ""), 401, "wrong password")
}
