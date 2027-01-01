package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
)

// addProvider has one that is on. Its ID is also the name that links use.
func addProvider(t *testing.T, database *db.DB, id, button, address string) {
	t.Helper()
	if _, err := database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, auto_register) VALUES (?1, ?1, ?2, 'generic_oidc', 'client', 'secret', ?3, 0)`, id, button, address); err != nil {
		t.Fatal(err)
	}
}

// connectTo connects people as they are called at a fakeSignInService.
func connectTo(t *testing.T, database *db.DB, provider, issuer string, people ...string) {
	t.Helper()
	for _, who := range people {
		if _, err := database.Exec(`INSERT INTO oauth_connections (id, member_id, provider_id, issuer, subject) VALUES (?1 || ?2, ?2, NULLIF(?1, 'environment'), ?3, 'id-' || ?2)`, provider, who, issuer); err != nil {
			t.Fatal(err)
		}
	}
}

func cookieOf(rec *httptest.ResponseRecorder, name string) string {
	for _, cookie := range rec.Result().Cookies() {
		if cookie.Name == name {
			return name + "=" + cookie.Value
		}
	}
	return ""
}

// browser follows a sign-in or a connection from its start to where it ends.
type browser struct {
	t       *testing.T
	router  http.Handler
	session string
}

// begin starts at a provider. finish comes back from it as person.
func (b browser) begin(provider string) (finish func(service *fakeSignInService, person string) *httptest.ResponseRecorder) {
	b.t.Helper()
	start := send(b.router, "GET", "/api/auth/oauth/login?provider="+provider, "", "")
	expect(b.t, start, 302, "start at "+provider)
	return b.away(start, start.Header().Get("Location"))
}

func (b browser) connect(provider, password string) (finish func(service *fakeSignInService, person string) *httptest.ResponseRecorder) {
	b.t.Helper()
	start := send(b.router, "POST", "/api/account/connect", `{"provider":"`+provider+`","currentPassword":"`+password+`"}`, b.session)
	expect(b.t, start, 200, "connect "+provider)
	var answer struct{ URL string }
	json.Unmarshal(start.Body.Bytes(), &answer)
	return b.away(start, answer.URL)
}

func (b browser) away(start *httptest.ResponseRecorder, address string) func(*fakeSignInService, string) *httptest.ResponseRecorder {
	away, err := url.Parse(address)
	if err != nil {
		b.t.Fatal(err)
	}
	return func(service *fakeSignInService, person string) *httptest.ResponseRecorder {
		service.person, service.nonce = person, away.Query().Get("nonce")
		cookie := cookieOf(start, stateCookie)
		if b.session != "" {
			cookie += "; session=" + b.session
		}
		return send(b.router, "GET", "/api/auth/oauth/callback?code=c&state="+away.Query().Get("state"), "", "", "Cookie", cookie)
	}
}

func landed(rec *httptest.ResponseRecorder) string {
	to, _ := url.QueryUnescape(rec.Header().Get("Location"))
	return to
}

func connectionsOf(t *testing.T, database *db.DB, who string) (providers string) {
	t.Helper()
	if err := database.QueryRow(`SELECT COALESCE(group_concat(p), '') FROM (SELECT COALESCE(provider_id, 'environment') p FROM oauth_connections WHERE member_id = ? ORDER BY p)`, who).Scan(&providers); err != nil {
		t.Fatal(err)
	}
	return providers
}

func TestOnePersonConnectsSeveralProviders(t *testing.T) {
	home, work := newFakeSignInService(t), newFakeSignInService(t)
	_, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom'), ('dad', 'Dad', 'parent', '#fff', 'fam', 'dad')`); err != nil {
		t.Fatal(err)
	}
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "dad", "dads-own-1")
	addProvider(t, database, "home", "Home login", home.URL)
	addProvider(t, database, "work", "Work", work.URL)
	router, _ := routerFor(database)
	session, _ := auth.CreateSession(database, "test-secret", "mom", "user")
	mom := browser{t, router, session}
	account := func() (info accountInfo) {
		json.Unmarshal(send(router, "GET", "/api/account", "", session).Body.Bytes(), &info)
		return info
	}

	if info := account(); len(info.Connections) != 0 || len(info.NotConnected) != 2 || info.NotConnected[0].Name != "home" {
		t.Fatalf("before: %+v", info)
	}
	for provider, service := range map[string]*fakeSignInService{"home": home, "work": work} {
		if to := landed(mom.connect(provider, momsPassword)(service, "mom")); !strings.Contains(to, "connected=") {
			t.Fatalf("connect %s: %s", provider, to)
		}
	}
	info := account()
	if len(info.Connections) != 2 || len(info.NotConnected) != 0 || info.Connections[0].ProviderName != "Home login" || info.Connections[0].ConnectedAt == nil || info.Connections[0].LastUsedAt != nil {
		t.Fatalf("connected: %+v", info)
	}
	stranger := browser{t, router, ""}
	if sessionOf(stranger.begin("work")(work, "mom")) == "" {
		t.Fatal("the second one does not sign in")
	}
	if info = account(); info.Connections[0].LastUsedAt != nil || info.Connections[1].LastUsedAt == nil {
		t.Fatalf("used: %+v", info.Connections)
	}

	// Both services call someone id-sam, and they are two people.
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('sam', 'Sam', 'kid', '#fff', 'fam', 'sam')`)
	connectTo(t, database, "home", home.URL, "sam")
	if rec := stranger.begin("work")(work, "sam"); sessionOf(rec) != "" {
		t.Fatal("the same ID at another provider signed in")
	}
	if to := landed(mom.connect("work", momsPassword)(work, "sam")); !strings.Contains(to, "connected=Work") {
		t.Fatalf("an ID that is only taken at the other one: %s", to)
	}
	if to := landed(mom.connect("home", momsPassword)(home, "sam")); !strings.Contains(to, "belongs to someone else") {
		t.Fatalf("someone else's: %s", to)
	}
	if got := connectionsOf(t, database, "mom"); got != "home,work" {
		t.Fatalf("mom has %s", got)
	}

	// An account that is connected to one can prove itself for another with its password.
	connectTo(t, database, "home", home.URL, "dad")
	waiting := stranger.begin("work")(work, "dad")
	if !strings.HasSuffix(landed(waiting), "/auth/oauth/connect") {
		t.Fatalf("dad at work: %s", landed(waiting))
	}
	link := func(rec *httptest.ResponseRecorder) *httptest.ResponseRecorder {
		return send(router, "POST", "/api/auth/oauth/link", `{"password":"dads-own-1"}`, "", "Cookie", cookieOf(rec, pendingCookie))
	}
	expect(t, link(waiting), 200, "connect it")
	if got := connectionsOf(t, database, "dad"); got != "home,work" {
		t.Fatalf("dad has %s", got)
	}

	// Disconnecting one leaves the others.
	expect(t, send(router, "POST", "/api/account/disconnect", `{"currentPassword":"`+momsPassword+`"}`, session), 400, "which one")
	expect(t, send(router, "POST", "/api/account/disconnect", `{"provider":"home","currentPassword":"`+momsPassword+`"}`, session), 200, "disconnect")
	if info = account(); len(info.Connections) != 1 || info.Connections[0].Provider != "work" || len(info.NotConnected) != 1 {
		t.Fatalf("after: %+v", info)
	}

	// One that is turned off stays in the list, and lets nobody in.
	database.Exec(`UPDATE oauth_providers SET enabled = 0 WHERE id = 'work'`)
	router, _ = routerFor(database)
	if info = account(); len(info.Connections) != 1 || info.Connections[0].Enabled {
		t.Fatalf("turned off: %+v", info)
	}
	expect(t, send(router, "GET", "/api/auth/oauth/login?provider=work", "", ""), 400, "start at one that is off")
}

func TestRemovingAProviderDeletesEveryConnection(t *testing.T) {
	home, work := newFakeSignInService(t), newFakeSignInService(t)
	_, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom'), ('dad', 'Dad', 'parent', '#fff', 'fam', 'dad'), ('sam', 'Sam', 'kid', '#fff', 'fam', 'sam'), ('kit', 'Kit', 'kid', '#fff', 'fam', 'kit')`); err != nil {
		t.Fatal(err)
	}
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "kit", "kits-1")
	addProvider(t, database, "home", "Home login", home.URL)
	addProvider(t, database, "work", "Work", work.URL)
	connectTo(t, database, "home", home.URL, "mom", "dad", "sam")
	connectTo(t, database, "work", work.URL, "mom", "sam")
	router, _ := routerFor(database)
	session, _ := auth.CreateSession(database, "test-secret", "mom", "user")
	dads, _ := auth.CreateSession(database, "test-secret", "dad", "user")
	counts := func() (got [][2]int) {
		var providers []struct{ Connected, Stranded int }
		json.Unmarshal(send(router, "GET", "/api/admin/oauth-providers", "", session).Body.Bytes(), &providers)
		for _, p := range providers {
			got = append(got, [2]int{p.Connected, p.Stranded})
		}
		return got
	}
	// Only Dad has neither a password nor another way in.
	if got := counts(); len(got) != 2 || got[0] != [2]int{3, 1} || got[1] != [2]int{2, 0} {
		t.Fatalf("counts %v", got)
	}

	// Under way: a sign-in, a connection, and a sign-in that waits for a password.
	signingIn := browser{t, router, ""}.begin("home")
	connecting := browser{t, router, session}.connect("home", momsPassword)
	waiting := browser{t, router, ""}.begin("home")(home, "kit")
	if !strings.HasSuffix(landed(waiting), "/auth/oauth/connect") {
		t.Fatalf("kit: %s", landed(waiting))
	}
	elsewhere := browser{t, router, ""}.begin("work")

	expect(t, send(router, "DELETE", "/api/admin/oauth-providers/home", "", dads), 403, "a parent removes it")
	expect(t, send(router, "DELETE", "/api/admin/oauth-providers/nope", "", session), 404, "no such provider")
	expect(t, send(router, "DELETE", "/api/admin/oauth-providers/home", "", session), 200, "remove")
	for who, want := range map[string]string{"mom": "work", "dad": "", "sam": "work", "kit": ""} {
		if got := connectionsOf(t, database, who); got != want {
			t.Errorf("%s has %q, want %q", who, got, want)
		}
	}
	var states int
	if database.QueryRow(`SELECT (SELECT COUNT(*) FROM oauth_states) + (SELECT COUNT(*) FROM oauth_pending_links)`).Scan(&states); states != 1 {
		t.Errorf("%d sign-ins are under way, want the one at work", states)
	}
	expect(t, send(router, "GET", "/api/auth/me", "", dads), 200, "an open session")

	// The same one again, with the same name and address.
	expect(t, send(router, "POST", "/api/admin/oauth-providers", `{"name":"home","displayName":"Home login","clientId":"client","clientSecret":"secret","issuerUrl":"`+home.URL+`","currentPassword":"`+momsPassword+`"}`, session), 201, "add it again")
	if got := counts(); len(got) != 2 || got[1] != [2]int{0, 0} {
		t.Errorf("counts after adding it again %v", got)
	}
	if rec := signingIn(home, "dad"); sessionOf(rec) != "" || !strings.Contains(landed(rec), "error=") {
		t.Errorf("a sign-in from before ended at %s", landed(rec))
	}
	if to := landed(connecting(home, "mom")); !strings.Contains(to, "error=") {
		t.Errorf("a connection from before ended at %s", to)
	}
	expect(t, send(router, "POST", "/api/auth/oauth/link", `{"password":"kits-1"}`, "", "Cookie", cookieOf(waiting, pendingCookie)), 409, "a password for one from before")
	if rec := (browser{t, router, ""}).begin("home")(home, "dad"); sessionOf(rec) != "" {
		t.Error("adding it again connected dad")
	}
	if rec := elsewhere(work, "mom"); sessionOf(rec) == "" {
		t.Errorf("the other provider: %s", landed(rec))
	}
}

// Turning a provider on again, or moving it back, does not bring back what was under way.
func TestTurningOffOrMovingAProviderEndsWhatIsUnderWay(t *testing.T) {
	home, work := newFakeSignInService(t), newFakeSignInService(t)
	_, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom'), ('kit', 'Kit', 'kid', '#fff', 'fam', 'kit')`); err != nil {
		t.Fatal(err)
	}
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "kit", "kits-1")
	addProvider(t, database, "home", "Home login", home.URL)
	addProvider(t, database, "work", "Work", work.URL)
	connectTo(t, database, "work", work.URL, "kit")
	router, _ := routerFor(database)
	session, _ := auth.CreateSession(database, "test-secret", "mom", "user")
	change := func(body string) {
		t.Helper()
		expect(t, send(router, "PUT", "/api/admin/oauth-providers/home", `{"currentPassword":"`+momsPassword+`",`+body+`}`, session), 200, body)
	}
	link := func(rec *httptest.ResponseRecorder) *httptest.ResponseRecorder {
		return send(router, "POST", "/api/auth/oauth/link", `{"password":"kits-1"}`, "", "Cookie", cookieOf(rec, pendingCookie))
	}
	for _, both := range [][2]string{
		{`"enabled":false`, `"enabled":true`},
		{`"clientSecret":"secret","issuerUrl":"` + work.URL + `"`, `"clientSecret":"secret","issuerUrl":"` + home.URL + `"`},
	} {
		signingIn := browser{t, router, ""}.begin("home")
		waiting := browser{t, router, ""}.begin("home")(home, "kit")
		change(both[0])
		expect(t, link(waiting), 409, "link after "+both[0])
		change(both[1])
		expect(t, link(waiting), 409, "link after "+both[1])
		if to := landed(signingIn(home, "kit")); !strings.Contains(to, "error=") {
			t.Errorf("a sign-in from before %s ended at %s", both[0], to)
		}
	}
	waiting := browser{t, router, ""}.begin("home")(home, "kit")
	change(`"displayName":"House"`)
	expect(t, link(waiting), 200, "link after another name on the button")
	if got := connectionsOf(t, database, "kit"); got != "home,work" {
		t.Fatalf("kit has %s", got)
	}
}

func TestAnAdminKeepsTheirOnlyWayIn(t *testing.T) {
	database, _ := household(t)
	addProvider(t, database, "home", "Home login", "https://home.example.com")
	addProvider(t, database, "work", "Work", "https://work.example.com")
	connectTo(t, database, "home", "https://home.example.com", "mom")
	connectTo(t, database, "work", "https://work.example.com", "mom")
	router, _ := routerFor(database)
	session, _ := auth.CreateSession(database, "test-secret", "mom", "user")
	expect(t, send(router, "DELETE", "/api/admin/oauth-providers/home", "", session), 200, "there is another")
	expect(t, send(router, "PUT", "/api/admin/oauth-providers/work", `{"enabled":false}`, session), 409, "turn the last one off")
	expect(t, send(router, "PUT", "/api/admin/oauth-providers/work", `{"displayName":"Office"}`, session), 200, "rename the last one")
	refused := send(router, "DELETE", "/api/admin/oauth-providers/work", "", session)
	expect(t, refused, 409, "the last one")
	if !strings.Contains(refused.Body.String(), "only way to sign in") || connectionsOf(t, database, "mom") != "work" {
		t.Fatalf("%s, and mom has %q", refused.Body, connectionsOf(t, database, "mom"))
	}
	givePassword(t, database, "mom", momsPassword)
	expect(t, send(router, "DELETE", "/api/admin/oauth-providers/work", "", session), 200, "with a password")
}

// A sign-in belongs to the provider where it began, whatever answers.
func TestAnAnswerFinishesOnlyItsOwnSignIn(t *testing.T) {
	home, work := newFakeSignInService(t), newFakeSignInService(t)
	_, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test'); INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom')`); err != nil {
		t.Fatal(err)
	}
	addProvider(t, database, "home", "Home login", home.URL)
	addProvider(t, database, "work", "Work", work.URL)
	connectTo(t, database, "work", work.URL, "mom")
	router, _ := routerFor(database)

	// Mom is connected at work only. Signing in at home asks home who she is.
	work.person = "mom"
	if rec := (browser{t, router, ""}).begin("home")(home, "mom"); sessionOf(rec) != "" {
		t.Fatal("home spoke for work")
	}
	start := send(router, "GET", "/api/auth/oauth/login?provider=work", "", "")
	away, _ := url.Parse(start.Header().Get("Location"))
	work.nonce = away.Query().Get("nonce")
	back := func(issuer string) *httptest.ResponseRecorder {
		return send(router, "GET", "/api/auth/oauth/callback?code=c&state="+away.Query().Get("state")+"&iss="+url.QueryEscape(issuer), "", "", "Cookie", cookieOf(start, stateCookie))
	}
	if rec := back(home.URL); sessionOf(rec) != "" || !strings.Contains(landed(rec), "another sign-in service") {
		t.Fatalf("an answer that names another service: %s", landed(rec))
	}

	// The address changes while someone is away.
	finish := browser{t, router, ""}.begin("work")
	database.Exec(`UPDATE oauth_providers SET issuer_url = ? WHERE id = 'work'`, home.URL)
	if rec := finish(work, "mom"); sessionOf(rec) != "" {
		t.Fatal("finished at another address, although the app had not noticed yet")
	}
}

func TestTheProviderFromTheEnvironment(t *testing.T) {
	service := newFakeSignInService(t)
	cfg := &config.Config{SessionSecret: "test-secret", OAuthAllowLocalLogin: true, OAuthProvider: "authentik", OAuthClientID: "client", OAuthClientSecret: "secret", OAuthIssuerURL: service.URL, OAuthAutoRegister: true}
	database, router, registry := setupOAuthAPI(t, cfg)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test'); INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom')`); err != nil {
		t.Fatal(err)
	}
	connectTo(t, database, oauth.EnvironmentID, service.URL, "mom")
	someone := browser{t, router, ""}
	if sessionOf(someone.begin("authentik")(service, "mom")) == "" || sessionOf(someone.begin("authentik")(service, "aunt")) == "" {
		t.Fatal("nobody signs in with it")
	}
	connections, err := registry.Connections(database, "mom")
	if got := connections["mom"]; err != nil || len(got) != 1 || got[0].Provider != oauth.EnvironmentID || got[0].ProviderName != "Authentik" || got[0].LastUsedAt == nil {
		t.Fatalf("%+v %v", got, err)
	}
	// Waiting for a password works without a row too, while the server has it.
	givePassword(t, database, "mom", momsPassword)
	if _, err := database.Exec(`DELETE FROM oauth_connections WHERE member_id = 'mom'`); err != nil {
		t.Fatal(err)
	}
	waiting := someone.begin("authentik")(service, "mom")
	link := func(to http.Handler) *httptest.ResponseRecorder {
		return send(to, "POST", "/api/auth/oauth/link", `{"password":"`+momsPassword+`"}`, "", "Cookie", cookieOf(waiting, pendingCookie))
	}
	gone, _ := routerFor(database)
	expect(t, link(gone), 409, "after the server lost it")
	expect(t, link(router), 200, "connect it")
	// One in Admin at the same address is another provider.
	addProvider(t, database, "home", "Home login", service.URL)
	registry.Reload()
	if rec := someone.begin("home")(service, "mom"); sessionOf(rec) != "" {
		t.Fatal("it let in someone who is connected to the other one")
	}
	// It is left out of the lists while the server does not have it.
	without := oauth.NewRegistry(database, &config.Config{})
	without.Load()
	if connections, err := without.Connections(database, ""); err != nil || len(connections) != 0 {
		t.Fatalf("%v %v", connections, err)
	}
}
