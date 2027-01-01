package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
)

func TestWhatSomeoneBeganEndsWhenTheirAccountChanges(t *testing.T) {
	for what, change := range map[string]string{
		"a new password": `{"password":"another-one-2","currentPassword":"right-one-1"}`,
		"a new role":     `{"role":"admin","currentPassword":"right-one-1"}`,
		"turned off":     `{"disabled":true}`,
		"turned on":      `{"disabled":false}`,
	} {
		t.Run(what, func(t *testing.T) {
			database, call := household(t)
			hash, _ := auth.HashPassword("right-one-1")
			later := time.Now().Add(time.Hour)
			if _, err := database.Exec(`UPDATE family_members SET username = id, password_hash = ? WHERE id IN ('mom', 'dad')`, hash); err != nil {
				t.Fatal(err)
			}
			for _, who := range []string{"mom", "dad"} {
				database.Exec(`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES (?1, ?1, 'fam', 'kid', ?1, ?2)`, who, later)
				database.Exec(`INSERT INTO oauth_states (id, state, code_verifier, nonce, member_id, session_id) VALUES (?1, ?1, 'v', 'n', ?1, 's')`, who)
			}
			// Dad pairs one wall screen, and has a code for another that nobody used yet.
			pair := func() (token string) {
				made := call("dad", "POST", "/api/kiosks", `{"name":"Hall"}`)
				var answer struct{ PairingToken string }
				json.Unmarshal(made.Body.Bytes(), &answer)
				return answer.PairingToken
			}
			claim := func(token string) int {
				return call("", "POST", "/api/kiosks/claim", `{"token":"`+token+`"}`).Code
			}
			if code := claim(pair()); code != 200 {
				t.Fatalf("pair a wall screen: %d", code)
			}
			unused := pair()

			expect(t, call("mom", "PUT", "/api/family/dad", change), 200, "change")
			left := func(query string) (count int) {
				if err := database.QueryRow(query).Scan(&count); err != nil {
					t.Fatal(err)
				}
				return count
			}
			if n := left(`SELECT COUNT(*) FROM invite_links WHERE created_by = 'dad'`); n != 0 {
				t.Errorf("%d invites left", n)
			}
			if n := left(`SELECT COUNT(*) FROM oauth_states WHERE member_id = 'dad'`); n != 0 {
				t.Errorf("%d unfinished connections left", n)
			}
			if code := claim(unused); code == 200 {
				t.Error("an unused pairing code still works")
			}
			if n := left(`SELECT COUNT(*) FROM sessions s JOIN family_members m ON m.id = s.member_id WHERE m.role = 'kiosk'`); n != 2 {
				t.Errorf("%d wall screens signed in, want the family's own and the new one", n)
			}
			if n := left(`SELECT (SELECT COUNT(*) FROM invite_links WHERE created_by = 'mom') + (SELECT COUNT(*) FROM oauth_states WHERE member_id = 'mom')`); n != 2 {
				t.Errorf("Mom has %d of her 2 left", n)
			}
		})
	}
}

func TestKnownBrowsersAreForgottenWhenTheAccountChanges(t *testing.T) {
	router, database := buildTestRouter(t)
	send(router, "POST", "/api/setup", newFamily, "")
	first := signInFrom(router, "192.0.2.1", "mom", "right-one-1")
	var known *http.Cookie
	for _, cookie := range first.Result().Cookies() {
		if cookie.Name == deviceCookie {
			known = cookie
		}
	}
	for i := range 25 {
		signInFrom(router, fmt.Sprintf("198.51.100.%d", i), "mom", "guess")
	}
	expect(t, signInFrom(router, "192.0.2.50", "mom", "right-one-1", known), 200, "a known browser")
	expect(t, signInFrom(router, "192.0.2.1", "mom", "right-one-1"), 200, "a known address")
	var id string
	database.QueryRow(`SELECT id FROM family_members WHERE username = 'mom'`).Scan(&id)
	if err := auth.EndUnfinished(database, id); err != nil {
		t.Fatal(err)
	}
	expect(t, signInFrom(router, "192.0.2.50", "mom", "right-one-1", known), 429, "a browser known from before")
	expect(t, signInFrom(router, "192.0.2.1", "mom", "right-one-1"), 429, "an address known from before")
}

func TestKnownBrowserCookies(t *testing.T) {
	router, database := buildTestRouter(t)
	send(router, "POST", "/api/setup", newFamily, "")
	limiter := newSignInLimiter(&config.Config{SessionSecret: "s"}, database)
	since := limiter.since("mom")
	cookie := func(expires time.Time) string {
		return fmt.Sprintf("b.%d.%s", expires.Unix(), limiter.sign("b", expires.Unix(), since))
	}
	later := time.Now().Add(time.Hour)
	if _, ok := limiter.knownBrowser(cookie(later), since); !ok {
		t.Error("a good cookie is refused")
	}
	if _, ok := limiter.knownBrowser(cookie(time.Now().Add(-time.Hour)), since); ok {
		t.Error("a cookie works after its time")
	}
	if _, ok := limiter.knownBrowser(strings.Replace(cookie(later), fmt.Sprint(later.Unix()), fmt.Sprint(later.Unix()+9), 1), since); ok {
		t.Error("its time can be changed")
	}
	database.Exec(`UPDATE family_members SET password_hash = 'another' WHERE username = 'mom'`)
	if limiter.since("mom") == since {
		t.Error("a cookie outlives the password")
	}
}
