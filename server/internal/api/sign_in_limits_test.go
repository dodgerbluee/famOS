package api

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sandershome/server/internal/auth"
)

const newFamily = `{"familyName":"Test","name":"Mom","username":"mom","password":"right-one-1"}`

func signInFrom(router http.Handler, address, username, password string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", "/api/auth/login", strings.NewReader(fmt.Sprintf(`{"username":%q,"password":%q}`, username, password)))
	req.RemoteAddr = address + ":1000"
	for _, cookie := range cookies {
		req.AddCookie(cookie)
	}
	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func TestHugeSignInsAreRefusedFirst(t *testing.T) {
	router, _ := buildTestRouter(t)
	send(router, "POST", "/api/setup", newFamily, "")
	long := strings.Repeat("a", longestUsername+1)
	for range 12 { // More than the limit of tries: it is refused before it is counted.
		expect(t, signInFrom(router, "192.0.2.1", long, "x"), 401, "a long name")
	}
	huge := strings.Repeat("a", 900_000)
	for _, path := range []string{"/api/auth/login", "/api/auth/oauth/link", "/api/invites/accept", "/api/kiosks/claim"} {
		body := httptest.NewRequest("POST", path, strings.NewReader(`{"username":"`+huge+`","password":"x"}`))
		counted := &countingBody{ReadCloser: body.Body}
		body.Body = counted
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, body)
		if rec.Code != 400 || counted.read > 64<<10 {
			t.Errorf("%s: %d after reading %d bytes", path, rec.Code, counted.read)
		}
	}
	admin := sessionOf(signInFrom(router, "192.0.2.1", "mom", "right-one-1"))
	expect(t, send(router, "POST", "/api/family", `{"name":"X","role":"kid","color":"#fff","username":"`+long+`","password":"long-enough"}`, admin), 400, "choose a long name")
}

type countingBody struct {
	io.ReadCloser
	read int
}

func (b *countingBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	b.read += n
	return n, err
}

func TestJunkNeitherResetsNorFillsTheCounts(t *testing.T) {
	limiter := newAttemptLimiter(8, time.Minute)
	for range 8 {
		limiter.fail("robin")
	}
	for i := range 60_000 {
		limiter.fail(fmt.Sprintf("junk %d", i))
	}
	if !limiter.blocked("robin") {
		t.Error("junk reset the count of a real name")
	}
	refused := 0
	for i := range 1000 {
		if limiter.blocked(fmt.Sprintf("person %d", i)) {
			refused++
		}
	}
	if refused > 5 {
		t.Errorf("junk blocked %d of 1000 other people", refused)
	}
	if len(limiter.counts) != attemptPlaces {
		t.Errorf("the counts grew to %d", len(limiter.counts))
	}
	short := newAttemptLimiter(1, time.Second)
	short.fail("robin")
	for deadline := time.Now().Add(4 * time.Second); short.blocked("robin"); time.Sleep(50 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("a count never ends")
		}
	}
	if a, b := network("2001:db8:1:2::1"), network("2001:db8:1:2:ffff::9"); a != b || network("192.0.2.1") != "192.0.2.1" {
		t.Errorf("networks %q and %q", a, b)
	}
}

func TestStrangersCannotLockAnAccountForTheFamily(t *testing.T) {
	router, database := buildTestRouter(t)
	send(router, "POST", "/api/setup", newFamily, "")
	session := sessionOf(signInFrom(router, "192.0.2.1", "mom", "right-one-1"))
	for i := range 25 {
		expect(t, signInFrom(router, fmt.Sprintf("198.51.100.%d", i), "mom", "guess"), 401, "guess from another address")
	}
	expect(t, signInFrom(router, "198.51.100.99", "mom", "right-one-1"), 429, "one more address")
	// A new browser at home, from where Mom signed in before.
	expect(t, signInFrom(router, "192.0.2.1", "mom", "right-one-1"), 200, "a new browser at a known address")
	expect(t, signInFrom(router, "198.51.100.98", "mom", "right-one-1"), 429, "signing in at home does not help strangers")

	// Someone who is signed in proves who they are apart from that.
	var id string
	database.QueryRow(`SELECT id FROM family_members WHERE username = 'mom'`).Scan(&id)
	change := func(current string) *httptest.ResponseRecorder {
		return send(router, "PUT", "/api/family/"+id, `{"password":"another-one-2","currentPassword":"`+current+`"}`, session)
	}
	for range 7 {
		expect(t, change("wrong"), 403, "wrong current password")
	}
	expect(t, change("right-one-1"), 200, "change the password during the attack")
	for range 8 {
		expect(t, change("wrong"), 403, "wrong again")
	}
	expect(t, change("another-one-2"), 429, "guessing on a stolen session")

	// A known address has no free guesses either.
	for range 8 {
		expect(t, signInFrom(router, "192.0.2.1", "mom", "guess"), 401, "guess at the known address")
	}
	expect(t, signInFrom(router, "192.0.2.1", "mom", "another-one-2"), 429, "too many at the known address")
}

func TestPasswordsWorkWhenSingleSignOnIsFirst(t *testing.T) {
	service := newFakeSignInService(t)
	database, call := household(t)
	hash, _ := auth.HashPassword("right-one-1")
	database.Exec(`UPDATE family_members SET username = id, password_hash = ? WHERE id IN ('mom', 'sam')`, hash)
	expect(t, call("mom", "POST", "/api/admin/oauth-providers", `{"name":"home","displayName":"Home","providerType":"generic_oidc","clientId":"c","clientSecret":"s","currentPassword":"right-one-1","issuerUrl":"`+service.URL+`"}`), 201, "add a provider")
	// The router of the tests has OAUTH_ALLOW_LOCAL_LOGIN off.
	if body := call("mom", "GET", "/api/admin/sign-in", "").Body.String(); !strings.Contains(body, `"passwordFirst":false`) {
		t.Fatalf("Admin says %s", body)
	}
	for _, who := range []string{"mom", "sam"} {
		expect(t, call("", "POST", "/api/auth/login", `{"username":"`+who+`","password":"right-one-1"}`), 200, who+" with a password")
	}
	test := func(who, address string) *httptest.ResponseRecorder {
		return call(who, "POST", "/api/admin/oauth-providers/test", `{"issuerUrl":"`+address+`"}`)
	}
	if body := test("mom", service.URL).Body.String(); !strings.Contains(body, `"ok":true`) {
		t.Errorf("test before saving: %s", body)
	}
	if body := test("mom", service.URL+"/wrong").Body.String(); !strings.Contains(body, `"ok":false`) {
		t.Errorf("test of a wrong address: %s", body)
	}
	expect(t, test("mom", "file:///etc/passwd"), 400, "not a web address")
	expect(t, test("dad", service.URL), 403, "a parent tests a provider")
}
