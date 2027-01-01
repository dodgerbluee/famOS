package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

// lasting is everything that gives a way in that outlives the session it was done with.
var lasting = map[string]struct {
	method, path, body string
	done               int
}{
	"add an admin":              {"POST", "/api/family", `"name":"New","role":"admin","color":"#fff","username":"new","password":"long-enough"`, 201},
	"make a parent an admin":    {"PUT", "/api/family/dad", `"role":"admin"`, 200},
	"invite an admin":           {"POST", "/api/invites", `"role":"admin"`, 200},
	"reset a parent's password": {"PUT", "/api/family/dad", `"password":"long-enough"`, 200},
	"reset an admin's password": {"PUT", "/api/family/eve", `"password":"long-enough"`, 200},
	"reset a kid's password":    {"PUT", "/api/family/sam", `"password":"kids"`, 200},
	"reset among other changes": {"PUT", "/api/family/sam", `"name":"Samuel","disabled":false,"password":"kids"`, 200},
	"add a sign-in provider":    {"POST", "/api/admin/oauth-providers", `"name":"new","displayName":"New","providerType":"generic_oidc","clientId":"c","clientSecret":"s","issuerUrl":"https://new.example.com"`, 201},
	"add one that is off":       {"POST", "/api/admin/oauth-providers", `"name":"new","displayName":"New","providerType":"generic_oidc","clientId":"c","clientSecret":"s","issuerUrl":"https://new.example.com","enabled":false`, 201},
	"move a provider":           {"PUT", "/api/admin/oauth-providers/off", `"issuerUrl":"https://thief.example.com","clientSecret":"s"`, 200},
	"another client":            {"PUT", "/api/admin/oauth-providers/off", `"clientId":"thief"`, 200},
	"another client secret":     {"PUT", "/api/admin/oauth-providers/off", `"clientSecret":"thief"`, 200},
	"another kind of provider":  {"PUT", "/api/admin/oauth-providers/off", `"providerType":"authentik"`, 200},
	"turn a provider on":        {"PUT", "/api/admin/oauth-providers/off", `"displayName":"Other","enabled":true`, 200},
	"give a kid a first one":    {"PUT", "/api/family/robin", `"username":"robin","password":"kids"`, 200},
}

func TestALastingWayInNeedsThePasswordOfWhoeverMakesIt(t *testing.T) {
	for what, change := range lasting {
		t.Run(what, func(t *testing.T) {
			database, call := household(t)
			givePassword(t, database, "mom", momsPassword)
			givePassword(t, database, "dad", "dads-old-one")
			givePassword(t, database, "sam", "sams-old-one")
			if _, err := database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES ('eve', 'Eve', 'admin', '#fff', 'fam', 'eve', 'x')`); err != nil {
				t.Fatal(err)
			}
			oldProvider(t, database)
			state := func() (state string) {
				if err := database.QueryRow(`SELECT (SELECT group_concat(id || name || role || COALESCE(username, '') || COALESCE(password_hash, '') || disabled || access_changes, '|') FROM (SELECT * FROM family_members ORDER BY id))
					|| (SELECT group_concat(name || display_name || provider_type || client_id || client_secret || issuer_url || auto_register || enabled) FROM oauth_providers)
					|| (SELECT COUNT(*) FROM invite_links) || '/' || (SELECT COUNT(*) FROM sessions)`).Scan(&state); err != nil {
					t.Fatal(err)
				}
				return state
			}
			try := func(typed string) (int, string) {
				t.Helper()
				if typed != "" {
					typed = fmt.Sprintf(`,"currentPassword":%q`, typed)
				}
				rec := call("mom", change.method, change.path, "{"+change.body+typed+"}")
				var answer struct{ Error string }
				json.Unmarshal(rec.Body.Bytes(), &answer)
				return rec.Code, answer.Error
			}
			before := state()
			refused := func(typed string, code int, says, when string) {
				t.Helper()
				if got, message := try(typed); got != code || !strings.Contains(message, says) {
					t.Errorf("%s: %d %q", when, got, message)
				}
				if state() != before {
					t.Fatalf("%s: something changed", when)
				}
			}
			refused("", 403, "type your current password", "missing")
			refused("dads-old-one", 403, "not your current password", "wrong")
			for range 7 {
				refused("guess", 403, "not your current password", "a guess")
			}
			refused(momsPassword, 429, "", "too many guesses")

			// The count belongs to the session, so another one of hers still works.
			token, err := auth.CreateSession(database, "test-secret", "mom", "user")
			if err != nil {
				t.Fatal(err)
			}
			router, _ := routerFor(database)
			expect(t, send(router, change.method, change.path, "{"+change.body+`,"currentPassword":"`+momsPassword+`"}`, token), change.done, "the right one")
			if state() == before {
				t.Fatal("nothing changed")
			}
		})
		t.Run(what+" without a password", func(t *testing.T) {
			database, call := household(t)
			database.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES ('eve', 'Eve', 'admin', '#fff', 'fam')`)
			oldProvider(t, database)
			for _, typed := range []string{"", `,"currentPassword":"guess"`} {
				rec := call("mom", change.method, change.path, "{"+change.body+typed+"}")
				expect(t, rec, 409, "refused")
				if body := rec.Body.String(); !strings.Contains(body, "Ask another admin to set one") || !strings.Contains(body, "reset-password") {
					t.Fatalf("says %s", body)
				}
			}
			var changed int
			database.QueryRow(`SELECT (SELECT COUNT(*) FROM invite_links) + (SELECT COUNT(*) FROM oauth_providers WHERE updated_at != 'before') + (SELECT COUNT(*) FROM family_members WHERE COALESCE(password_hash, '') != '' OR name IN ('New', 'Samuel') OR (role = 'admin' AND id NOT IN ('mom', 'eve')))`).Scan(&changed)
			if changed != 0 {
				t.Fatal("something changed")
			}
		})
	}
}

func oldProvider(t *testing.T, database *db.DB) {
	t.Helper()
	if _, err := database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register, enabled, created_at, updated_at)
		VALUES ('off', 'old', 'Old', 'generic_oidc', 'c', ?, 'https://old.example.com', 'openid', FALSE, FALSE, 'before', 'before')`, database.Seal("old-secret")); err != nil {
		t.Fatal(err)
	}
}

func TestEverydayChangesToPeopleNeedNoPassword(t *testing.T) {
	database, call := household(t)
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "dad", "dads-old-one")
	database.Exec(`UPDATE family_members SET role = 'admin' WHERE id = 'dad'`)
	oldProvider(t, database)
	database.Exec(`UPDATE oauth_providers SET enabled = TRUE, auto_register = TRUE`)
	for _, step := range []struct {
		method, path, body string
		done               int
	}{
		{"POST", "/api/family", `{"name":"Lee","role":"parent","color":"#fff","username":"lee","password":"long-enough"}`, 201},
		{"POST", "/api/family", `{"name":"Kit","role":"kid","color":"#fff","username":"kit","password":"kids"}`, 201},
		{"POST", "/api/invites", `{"role":"parent"}`, 200},
		{"POST", "/api/invites", `{"role":"kid"}`, 200},
		{"PUT", "/api/family/dad", `{"name":"Papa","role":"admin","username":"papa","email":"papa@example.com"}`, 200},
		{"PUT", "/api/family/dad", `{"role":"parent"}`, 200},
		{"PUT", "/api/family/dad", `{"disabled":true}`, 200},
		{"PUT", "/api/family/dad", `{"disabled":false,"password":""}`, 200},
		// As the form sends it, with everything that stays as it was.
		{"PUT", "/api/admin/oauth-providers/off", `{"displayName":"Renamed","providerType":"generic_oidc","clientId":"c","issuerUrl":"https://old.example.com","scopes":"openid,email","autoRegister":true,"enabled":true}`, 200},
		{"PUT", "/api/admin/oauth-providers/off", `{"autoRegister":false}`, 200},
		{"PUT", "/api/admin/oauth-providers/off", `{"autoRegister":true}`, 200},
		{"PUT", "/api/admin/oauth-providers/off", `{"enabled":false}`, 200},
		{"DELETE", "/api/admin/oauth-providers/off", "", 200},
	} {
		expect(t, call("mom", step.method, step.path, step.body), step.done, step.body)
	}
}

// A parent may reset a password too, and a stolen session of theirs is no different.
func TestAParentWhoResetsAPasswordConfirmsItToo(t *testing.T) {
	database, call := household(t)
	reset := func(typed string) int {
		return call("dad", "PUT", "/api/family/sam", `{"username":"sam","password":"kids","currentPassword":"`+typed+`"}`).Code
	}
	if code := reset("guess"); code != 409 {
		t.Fatalf("without a password of their own: %d", code)
	}
	givePassword(t, database, "dad", "dads-own-1")
	if code := reset("guess"); code != 403 {
		t.Fatalf("with a wrong one: %d", code)
	}
	if code := reset("dads-own-1"); code != 200 {
		t.Fatalf("with the right one: %d", code)
	}
}

func TestWrongTriesCountForOneSession(t *testing.T) {
	const guess, right = `"currentPassword":"guess"}`, `"currentPassword":"` + momsPassword + `"}`
	database, _ := household(t)
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "dad", momsPassword)
	oldProvider(t, database)
	router, _ := routerFor(database)
	session := func(who string) string {
		token, err := auth.CreateSession(database, "test-secret", who, "user")
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	everything := map[string][3]string{
		"own password":      {"PUT", "/api/family/mom", `{"password":"another-one-2",`},
		"own username":      {"PUT", "/api/family/mom", `{"username":"mum",`},
		"own email":         {"PUT", "/api/family/mom", `{"email":"mum@example.com",`},
		"connect":           {"POST", "/api/account/connect", `{"provider":"old",`},
		"disconnect":        {"POST", "/api/account/disconnect", `{"provider":"off",`},
		"delete":            {"POST", "/api/account/delete", `{`},
		"someone's":         {"PUT", "/api/family/sam", `{"username":"sam","password":"kids",`},
		"a new admin":       {"PUT", "/api/family/dad", `{"role":"admin",`},
		"an admin's invite": {"POST", "/api/invites", `{"role":"admin",`},
		"a provider":        {"PUT", "/api/admin/oauth-providers/off", `{"enabled":true,`},
	}
	for what, change := range everything {
		stolen := session("mom")
		for range 8 {
			expect(t, send(router, change[0], change[1], change[2]+guess, stolen), 403, what)
		}
		// Used up for this session, whatever it tries next.
		for next, other := range everything {
			expect(t, send(router, other[0], other[1], other[2]+right, stolen), 429, what+", then "+next)
		}
		// Not for another one of the same person, nor for anyone else.
		expect(t, send(router, "POST", "/api/account/disconnect", `{"provider":"off",`+right, session("mom")), 200, what+", from another device")
		expect(t, send(router, "POST", "/api/account/disconnect", `{"provider":"off",`+right, session("dad")), 200, what+", by someone else")
	}
}
