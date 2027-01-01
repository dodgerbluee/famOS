package api

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
)

// fakeSignInService is a small OpenID Connect provider. person is who signs in
// next, and nonce is what its token repeats.
type fakeSignInService struct {
	*httptest.Server
	person, nonce string
	// asked runs while Horizon waits for the answer.
	asked func()
}

func newFakeSignInService(t *testing.T) *fakeSignInService {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	b64 := base64.RawURLEncoding.EncodeToString
	s := &fakeSignInService{}
	mux := http.NewServeMux()
	reply := func(w http.ResponseWriter, v any) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(v)
	}
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		reply(w, map[string]any{"issuer": s.URL, "authorization_endpoint": s.URL + "/authorize", "token_endpoint": s.URL + "/token",
			"jwks_uri": s.URL + "/keys", "userinfo_endpoint": s.URL + "/me", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		reply(w, map[string]any{"keys": []any{map[string]string{"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "k",
			"n": b64(key.N.Bytes()), "e": b64(big.NewInt(int64(key.E)).Bytes())}}})
	})
	mux.HandleFunc("/me", func(w http.ResponseWriter, r *http.Request) {
		reply(w, map[string]string{"sub": "id-" + s.person, "preferred_username": s.person, "name": s.person})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		if s.asked != nil {
			s.asked()
		}
		claims, _ := json.Marshal(map[string]any{"iss": s.URL, "aud": "client", "sub": "id-" + s.person, "nonce": s.nonce,
			"preferred_username": s.person, "name": s.person, "iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix()})
		signed := b64([]byte(`{"alg":"RS256","kid":"k"}`)) + "." + b64(claims)
		digest := sha256.Sum256([]byte(signed))
		signature, _ := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
		reply(w, map[string]any{"access_token": "a", "token_type": "Bearer", "id_token": signed + "." + b64(signature)})
	})
	s.Server = httptest.NewServer(mux)
	t.Cleanup(s.Close)
	return s
}

func TestSingleSignOnFromStartToFinish(t *testing.T) {
	service := newFakeSignInService(t)
	cfg := &config.Config{SessionSecret: "test-secret", OAuthAllowLocalLogin: true}
	database, router, registry := setupOAuthAPI(t, cfg)
	hash, _ := auth.HashPassword("pw")
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register, enabled, created_at, updated_at)
			VALUES ('p', 'home', 'Home', 'generic_oidc', 'client', 'secret', '` + service.URL + `', 'openid,profile', 0, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`); err != nil {
		t.Fatal(err)
	}
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom', ?)`, hash)
	registry.Load()

	otherBrowser := false
	// signIn follows the redirects and returns where the browser ends up.
	signIn := func(person string, tamper func(callback url.Values)) (url.Values, *httptest.ResponseRecorder) {
		t.Helper()
		start := httptest.NewRecorder()
		router.ServeHTTP(start, httptest.NewRequest("GET", "/api/auth/oauth/login?provider=home", nil))
		away, err := url.Parse(start.Header().Get("Location"))
		if err != nil || start.Code != http.StatusFound {
			t.Fatalf("start: %d %s", start.Code, start.Body)
		}
		service.person, service.nonce = person, away.Query().Get("nonce")
		back := url.Values{"code": {"c"}, "state": {away.Query().Get("state")}}
		if tamper != nil {
			tamper(back)
		}
		done := httptest.NewRecorder()
		returning := httptest.NewRequest("GET", "/api/auth/oauth/callback?"+back.Encode(), nil)
		if !otherBrowser {
			for _, cookie := range start.Result().Cookies() {
				returning.AddCookie(cookie)
			}
		}
		router.ServeHTTP(done, returning)
		landed, _ := url.Parse(done.Header().Get("Location"))
		return landed.Query(), done
	}

	if got, rec := signIn("stranger", nil); !strings.Contains(got.Get("error"), "No account") || sessionOf(rec) != "" {
		t.Fatalf("stranger: %v", got)
	}
	if got, rec := signIn("mom", func(back url.Values) { back.Set("state", "made-up") }); got.Get("error") == "" || sessionOf(rec) != "" {
		t.Fatalf("made-up state: %v", got)
	}
	if got, rec := signIn("mom", func(url.Values) { service.nonce = "replayed" }); got.Get("error") == "" || sessionOf(rec) != "" {
		t.Fatalf("replayed token: %v", got)
	}

	// The username matches an account with a password, so it must be proven once, in the
	// browser that signed in. The address must not say anything that could be passed on.
	var pending *http.Cookie
	offered := func() {
		t.Helper()
		_, rec := signIn("mom", nil)
		if to := rec.Header().Get("Location"); to != "http://example.com/auth/oauth/connect" || sessionOf(rec) != "" {
			t.Fatalf("first sign-in went to %s", to)
		}
		pending = nil
		for _, cookie := range rec.Result().Cookies() {
			if cookie.Name == pendingCookie {
				pending = cookie
			}
		}
		if pending == nil || !pending.HttpOnly || pending.SameSite != http.SameSiteStrictMode || pending.MaxAge != 600 {
			t.Fatalf("cookie: %v", pending)
		}
	}
	ask := func(method, body string, cookie *http.Cookie) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "/api/auth/oauth/link", strings.NewReader(body))
		if cookie != nil {
			req.AddCookie(cookie)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	link := func(password string) *httptest.ResponseRecorder {
		return ask("POST", `{"password":"`+password+`"}`, pending)
	}
	identity := func() (id string) {
		database.QueryRow(`SELECT COALESCE(oauth_provider_id, '') FROM family_members WHERE id = 'mom'`).Scan(&id)
		return id
	}
	offered()
	if shown := ask("GET", "", pending); shown.Code != 200 || !strings.Contains(shown.Body.String(), `"username":"mom"`) {
		t.Fatalf("what is connected: %d %s", shown.Code, shown.Body)
	}
	expect(t, ask("GET", "", nil), 409, "another browser asks what is connected")
	expect(t, ask("POST", `{"password":"pw"}`, nil), 409, "the right password in another browser")
	expect(t, link("wrong"), 401, "link with a wrong password")
	if err := auth.EndUnfinished(database, "mom"); err != nil {
		t.Fatal(err)
	}
	expect(t, link("pw"), 409, "link after a change of the account")
	offered()
	database.Exec(`UPDATE oauth_pending_links SET created_at = datetime('now', '-11 minutes')`)
	expect(t, link("pw"), 409, "link after ten minutes")
	offered()
	expect(t, ask("DELETE", "", pending), 200, "cancel")
	expect(t, link("pw"), 409, "link after cancelling")
	offered()
	database.Exec(`UPDATE family_members SET oauth_provider = 'home', oauth_issuer = ?, oauth_provider_id = 'other' WHERE id = 'mom'`, service.URL)
	expect(t, link("pw"), 409, "link an account that was connected to something else meanwhile")
	if got, rec := signIn("mom", nil); !strings.Contains(got.Get("error"), "already connected") || sessionOf(rec) != "" {
		t.Fatalf("an account that has another identity: %v", got)
	}
	if identity() != "other" {
		t.Fatalf("the identity was replaced by %q", identity())
	}
	database.Exec(`UPDATE family_members SET oauth_provider = '', oauth_provider_id = '' WHERE id = 'mom'`)
	offered()
	if done := link("pw"); done.Code != 200 || sessionOf(done) == "" || identity() != "id-mom" {
		t.Fatalf("link: %d %s, connected to %q", done.Code, done.Body, identity())
	}
	database.Exec(`UPDATE family_members SET oauth_provider = '', oauth_provider_id = '' WHERE id = 'mom'`)
	expect(t, link("pw"), 409, "link twice")
	database.Exec(`UPDATE family_members SET oauth_provider = 'home', oauth_provider_id = 'id-mom' WHERE id = 'mom'`)
	if got, rec := signIn("mom", nil); got.Get("error") != "" || sessionOf(rec) == "" {
		t.Fatalf("sign-in after linking: %v", got)
	}
	otherBrowser = true
	if got, rec := signIn("mom", nil); !strings.Contains(got.Get("error"), "another browser") || sessionOf(rec) != "" {
		t.Fatalf("sign-in that began in another browser: %v", got)
	}
	otherBrowser = false
	database.Exec(`UPDATE family_members SET password_hash = '', oauth_issuer = ?, oauth_provider_id = 'someone-before' WHERE id = 'mom'`, service.URL)
	if got, rec := signIn("mom", nil); !strings.Contains(got.Get("error"), "already connected") || sessionOf(rec) != "" {
		t.Fatalf("a reused username took over an account: %v", got)
	}
	// Neither does one that was never used with single sign-on, although whoever is
	// signed in to it stays so.
	open, err := auth.CreateSession(database, "test-secret", "mom", "user")
	if err != nil {
		t.Fatal(err)
	}
	database.Exec(`UPDATE family_members SET oauth_provider = '', oauth_provider_id = '' WHERE id = 'mom'`)
	if got, rec := signIn("mom", nil); !strings.Contains(got.Get("error"), "Ask an admin to set one") || sessionOf(rec) != "" {
		t.Fatalf("an account without a password: %v", got)
	}
	if _, err := auth.ValidateSession(database, "test-secret", open); err != nil {
		t.Fatalf("signed out: %v", err)
	}
	database.Exec(`UPDATE family_members SET password_hash = ? WHERE id = 'mom'`, hash)
	offered()
	for range 8 {
		link("wrong")
	}
	expect(t, link("pw"), 429, "link after many wrong passwords")

	// Mom connects another sign-in from Settings, and only from there.
	momSession, err := auth.CreateSession(database, "test-secret", "mom", "user")
	if err != nil {
		t.Fatal(err)
	}
	start := func(password string) *httptest.ResponseRecorder {
		return send(router, "POST", "/api/account/connect", `{"provider":"home","currentPassword":"`+password+`"}`, momSession)
	}
	expect(t, start("wrong"), 403, "connect with a wrong password")
	expect(t, send(router, "POST", "/api/account/connect", `{"provider":"home","currentPassword":"pw"}`, ""), 401, "connect while signed out")
	// Mom's account is already linked. Without a password, an open session proves nothing.
	database.Exec(`UPDATE family_members SET password_hash = '' WHERE id = 'mom'`)
	refused := start("")
	expect(t, refused, 409, "connect without a password")
	if !strings.Contains(refused.Body.String(), "to set one under Admin") {
		t.Fatalf("refusal: %s", refused.Body)
	}
	var begun int
	if database.QueryRow(`SELECT COUNT(*) FROM oauth_states WHERE member_id = 'mom'`).Scan(&begun); begun != 0 {
		t.Fatal("a refused connection was begun")
	}
	database.Exec(`UPDATE family_members SET password_hash = ? WHERE id = 'mom'`, hash)
	// finish connects with session, after meanwhile happened at the provider.
	finish := func(session string, meanwhile func()) string {
		t.Helper()
		started := start("pw")
		expect(t, started, 200, "connect")
		var answer struct{ URL string }
		json.Unmarshal(started.Body.Bytes(), &answer)
		away, _ := url.Parse(answer.URL)
		service.person, service.nonce = "mom-at-work", away.Query().Get("nonce")
		meanwhile()
		back := httptest.NewRequest("GET", "/api/auth/oauth/callback?code=c&state="+away.Query().Get("state"), nil)
		for _, cookie := range started.Result().Cookies() {
			back.AddCookie(cookie)
		}
		back.AddCookie(&http.Cookie{Name: "session", Value: session})
		done := httptest.NewRecorder()
		router.ServeHTTP(done, back)
		return done.Header().Get("Location")
	}
	another, err := auth.CreateSession(database, "test-secret", "mom", "user")
	if err != nil {
		t.Fatal(err)
	}
	if to := finish(another, func() {}); !strings.Contains(to, "/settings/account?error=") {
		t.Fatalf("finished in another session: %s", to)
	}
	changed := func() {
		if err := auth.EndUnfinished(database, "mom"); err != nil {
			t.Fatal(err)
		}
	}
	if to := finish(momSession, changed); !strings.Contains(to, "error=") {
		t.Fatalf("finished after a change of the account: %s", to)
	}
	service.asked = changed
	if to := finish(momSession, func() {}); !strings.Contains(to, "error=") {
		t.Fatalf("finished after a change while the provider answered: %s", to)
	}
	service.asked = nil
	if to := finish(momSession, func() {}); !strings.Contains(to, "/settings/account?connected=Home") {
		t.Fatalf("after connecting: %s", to)
	}
	var connected string
	if database.QueryRow(`SELECT oauth_provider_id FROM family_members WHERE id = 'mom'`).Scan(&connected); connected != "id-mom-at-work" {
		t.Fatalf("connected %q", connected)
	}

	database.Exec(`UPDATE oauth_providers SET auto_register = 1`)
	registry.Load()
	if got, rec := signIn("aunt", nil); got.Get("error") != "" || sessionOf(rec) == "" {
		t.Fatalf("new person with automatic accounts on: %v", got)
	}
	var role string
	database.QueryRow(`SELECT role FROM family_members WHERE username = 'aunt'`).Scan(&role)
	if role != "parent" {
		t.Fatalf("new person is %q, want parent", role)
	}
}
