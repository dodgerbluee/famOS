package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
)

// checkedProvider knows one client, and keeps every secret that it was sent.
func checkedProvider(t *testing.T) (address string, secrets *[]string) {
	t.Helper()
	secrets = &[]string{}
	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"issuer": server.URL, "authorization_endpoint": server.URL + "/authorize", "token_endpoint": server.URL + "/token"})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		id, secret, ok := r.BasicAuth()
		if !ok {
			id, secret = r.FormValue("client_id"), r.FormValue("client_secret")
		}
		*secrets = append(*secrets, secret)
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(400)
		if id == "c" && secret == "old-secret" {
			w.Write([]byte(`{"error":"invalid_grant"}`))
			return
		}
		w.Write([]byte(`{"error":"invalid_client"}`))
	})
	return server.URL, secrets
}

func TestAProviderIsTriedWithItsSecret(t *testing.T) {
	address, secrets := checkedProvider(t)
	elsewhere, stolen := checkedProvider(t)
	database, call := household(t)
	oldProvider(t, database)
	database.Exec(`UPDATE oauth_providers SET issuer_url = ?`, address)

	try := func(path, body string) oauth.CheckResult {
		t.Helper()
		rec := call("mom", "POST", "/api/admin/oauth-providers/"+path, body)
		expect(t, rec, 200, body)
		var result oauth.CheckResult
		json.Unmarshal(rec.Body.Bytes(), &result)
		return result
	}
	typed := func(id, address, client, secret string) string {
		body, _ := json.Marshal(map[string]string{"id": id, "providerType": "generic_oidc", "issuerUrl": address, "clientId": client, "clientSecret": secret})
		return string(body)
	}
	works := func(result oauth.CheckResult) string {
		text, _ := json.Marshal(result.Works)
		return string(text)
	}
	for _, step := range []struct{ what, path, body, want string }{
		{"saved settings", "off/test", "", "true"},
		{"typed settings", "test", typed("", address, " c ", "old-secret"), "true"},
		{"a wrong secret", "test", typed("", address, "c", "wrong"), "false"},
		{"a new secret for a saved one", "test", typed("off", address, "c", "wrong"), "false"},
		{"the saved secret", "test", typed("off", address, "c", ""), "true"},
		{"no secret", "test", typed("", address, "c", ""), "null"},
		{"not a provider", "test", typed("", address+"/wrong", "c", "s"), "false"},
	} {
		if got := try(step.path, step.body); works(got) != step.want {
			t.Errorf("%s: %s %q", step.what, works(got), got.Reason)
		}
	}

	// The saved secret belongs to one address and one client.
	*secrets = nil
	for _, body := range []string{typed("off", elsewhere, "c", ""), typed("off", address+"/", "c", ""), typed("off", address, "other", "")} {
		if got := try("test", body); works(got) == "true" {
			t.Errorf("%s: %q", body, got.Reason)
		}
	}
	if len(*stolen) != 0 || slices.Contains(*secrets, "old-secret") {
		t.Fatalf("the saved secret was sent: %v, elsewhere %v", *secrets, *stolen)
	}

	database.Exec(`UPDATE oauth_providers SET client_secret = 'enc:v1:broken'`)
	for path, body := range map[string]string{"off/test": "", "test": typed("off", address, "c", "")} {
		if got := try(path, body); works(got) != "false" || !strings.Contains(got.Reason, "can’t be read any more") {
			t.Errorf("unreadable secret: %q", got.Reason)
		}
	}
	expect(t, call("mom", "POST", "/api/admin/oauth-providers/test", typed("", "file:///etc/passwd", "c", "s")), 400, "not a web address")
	expect(t, call("mom", "POST", "/api/admin/oauth-providers/test", typed("gone", address, "c", "")), 404, "no such provider")
	expect(t, call("dad", "POST", "/api/admin/oauth-providers/test", typed("", address, "c", "s")), 403, "a parent tests settings")
	expect(t, call("dad", "POST", "/api/admin/oauth-providers/off/test", ""), 403, "a parent tests a saved one")
}

func TestAnAdminDisconnectsSingleSignOn(t *testing.T) {
	database, call := household(t)
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "sam", "sams-own-1")
	for _, provider := range []string{"home", "work"} {
		addProvider(t, database, provider, provider+" login", "https://"+provider+".example.com")
		connectTo(t, database, provider, "https://"+provider+".example.com", "mom", "dad", "sam")
	}
	disconnect := func(who, whom string) *httptest.ResponseRecorder {
		return call(who, "POST", "/api/admin/users/"+whom+"/disconnect", `{"provider":"home"}`)
	}
	link := func(id string) (link string) {
		database.QueryRow(`SELECT COALESCE(group_concat(provider_id), '') FROM (SELECT provider_id FROM oauth_connections WHERE member_id = ? AND subject = 'id-' || member_id ORDER BY provider_id)`, id).Scan(&link)
		return link
	}
	sessions := func(id string) (count int) {
		database.QueryRow(`SELECT COUNT(*) FROM sessions WHERE member_id = ?`, id).Scan(&count)
		return count
	}

	for _, who := range []string{"dad", "robin", "wall"} {
		expect(t, disconnect(who, "sam"), 403, who+" is no admin")
	}
	expect(t, disconnect("", "sam"), 401, "signed out")
	expect(t, disconnect("mom", "mom"), 400, "her own")
	noPassword := disconnect("mom", "dad")
	expect(t, noPassword, 409, "no password")
	if !strings.Contains(noPassword.Body.String(), "Set a password first, or they can’t get in") {
		t.Fatalf("says %s", noPassword.Body)
	}
	givePassword(t, database, "robin", "robins-1")
	expect(t, disconnect("mom", "robin"), 409, "not connected")
	expect(t, call("mom", "POST", "/api/admin/users/sam/disconnect", ""), 400, "which one")
	expect(t, disconnect("mom", "wall"), 404, "a wall screen")
	expect(t, disconnect("mom", "nobody"), 404, "nobody")
	for _, id := range []string{"mom", "dad", "sam"} {
		if link(id) != "home,work" || sessions(id) != 1 {
			t.Fatalf("%s changed: %s, %d sessions", id, link(id), sessions(id))
		}
	}

	// Dad gets a password, and has more than one device, a connection that he began
	// and a wall screen that he paired.
	givePassword(t, database, "dad", "dads-own-1")
	if _, err := auth.CreateSession(database, "test-secret", "dad", "user"); err != nil {
		t.Fatal(err)
	}
	if err := oauth.CreateState(database, "begun", "v", "n", "", oauth.Identity{ProviderID: "home"}, "dad", "s"); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES ('i', 'i', 'fam', 'kid', 'dad', '2999-01-01');
		INSERT INTO kiosk_pairing_tokens (id, token, family_id, created_by, status, expires_at) VALUES ('k', 'k', 'fam', 'dad', 'approved', '2999-01-01')`); err != nil {
		t.Fatal(err)
	}
	before, _ := auth.AccessChanges(database, "dad")
	expect(t, disconnect("mom", "dad"), 200, "disconnect")
	if link("dad") != "work" || sessions("dad") != 0 {
		t.Fatalf("still %q with %d sessions", link("dad"), sessions("dad"))
	}
	expect(t, call("dad", "GET", "/api/family", ""), 401, "his open device")
	if stored, _ := oauth.ConsumeState(database, "begun"); stored != nil {
		t.Fatal("a connection that he began can still be finished")
	}
	var kept int
	database.QueryRow(`SELECT (SELECT COUNT(*) FROM invite_links WHERE id = 'i') + (SELECT COUNT(*) FROM kiosk_pairing_tokens WHERE id = 'k' AND status = 'approved')`).Scan(&kept)
	if kept != 2 {
		t.Fatal("his invite or wall screen code stopped working")
	}
	// A connection that is waiting for his password and a browser that he used before carry the old count.
	if after, _ := auth.AccessChanges(database, "dad"); after == before {
		t.Fatal("a waiting connection or a known browser still counts")
	}
	if sessions("mom") != 1 || sessions("sam") != 1 || sessions("wall") != 1 || link("sam") != "home,work" {
		t.Fatal("someone else was touched")
	}
	expect(t, call("wall", "GET", "/api/family", ""), 200, "the wall screen stays signed in")
	expect(t, call("", "POST", "/api/auth/login", `{"username":"dad","password":"dads-own-1"}`), 200, "his password works")
	expect(t, disconnect("mom", "dad"), 409, "twice")
}

// After it, single sign-on asks for the password before it connects again.
func TestDisconnectedSingleSignOnConnectsAgainWithThePassword(t *testing.T) {
	service := newFakeSignInService(t)
	_, database := buildTestRouter(t)
	hash, _ := auth.HashPassword("dads-own-1")
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url) VALUES ('p', 'home', 'Home', 'generic_oidc', 'client', 'secret', '` + service.URL + `');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('dad', 'Dad', 'parent', '#fff', 'fam', 'dad')`); err != nil {
		t.Fatal(err)
	}
	connectTo(t, database, "p", service.URL, "dad")
	database.Exec(`UPDATE family_members SET password_hash = ? WHERE id = 'dad'`, hash)
	router, _ := routerFor(database)
	mom, err := auth.CreateSession(database, "test-secret", "mom", "user")
	if err != nil {
		t.Fatal(err)
	}
	// The sign-in begins before Dad is disconnected, and ends after.
	start := send(router, "GET", "/api/auth/oauth/login?provider=home", "", "")
	away, _ := url.Parse(start.Header().Get("Location"))
	expect(t, send(router, "POST", "/api/admin/users/dad/disconnect", `{"provider":"p"}`, mom), 200, "disconnect")
	service.person, service.nonce = "dad", away.Query().Get("nonce")
	back := httptest.NewRequest("GET", "/api/auth/oauth/callback?code=c&state="+away.Query().Get("state"), nil)
	for _, cookie := range start.Result().Cookies() {
		back.AddCookie(cookie)
	}
	done := httptest.NewRecorder()
	router.ServeHTTP(done, back)
	if to := done.Header().Get("Location"); !strings.HasSuffix(to, "/auth/oauth/connect") || sessionOf(done) != "" {
		t.Fatalf("landed on %s", to)
	}
}

func TestAProviderGetsItsNameFromTheButton(t *testing.T) {
	database, call := household(t)
	givePassword(t, database, "mom", momsPassword)
	add := func(button string) (made struct {
		ID, Name, ProviderType, Scopes string
		AutoRegister, Enabled          bool
	}) {
		t.Helper()
		rec := call("mom", "POST", "/api/admin/oauth-providers", `{"displayName":"`+button+`","clientId":"c","clientSecret":"s","issuerUrl":"https://id.example.com","currentPassword":"`+momsPassword+`"}`)
		expect(t, rec, 201, "add "+button)
		json.Unmarshal(rec.Body.Bytes(), &made)
		return made
	}
	first := add("Home login")
	if first.Name != "home-login" || first.ProviderType != "generic_oidc" || first.Scopes != "openid,profile,email" || first.AutoRegister || !first.Enabled {
		t.Fatalf("made %+v", first)
	}
	expect(t, call("mom", "POST", "/api/admin/oauth-providers", `{"displayName":" home LOGIN ","clientId":"c","clientSecret":"s","issuerUrl":"https://id.example.com","currentPassword":"`+momsPassword+`"}`), 409, "the same name on the button")
	if second := add("Home, login"); second.Name != "home-login-2" {
		t.Fatalf("the second is %q", second.Name)
	}
	rec := call("mom", "PUT", "/api/admin/oauth-providers/"+first.ID, `{"displayName":"Work"}`)
	if expect(t, rec, 200, "rename"); !strings.Contains(rec.Body.String(), `"name":"home-login"`) {
		t.Fatalf("renamed to %s", rec.Body)
	}
	expect(t, call("mom", "PUT", "/api/admin/oauth-providers/"+first.ID, `{"displayName":"Home, login"}`), 409, "a name that another has")
	expect(t, call("mom", "POST", "/api/admin/oauth-providers", `{"name":"mine","displayName":"Mine","providerType":"authentik","clientId":"c","clientSecret":"s","issuerUrl":"https://id.example.com","currentPassword":"`+momsPassword+`"}`), 201, "with a name and type of its own")
}

// An account belongs to a server, not to what the provider is called here.
func TestANewAddressDisconnectsEveryone(t *testing.T) {
	old, other := newFakeSignInService(t), newFakeSignInService(t)
	_, database := buildTestRouter(t)
	if _, err := database.Exec(`INSERT INTO families (id, name) VALUES ('fam', 'Test');
		INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, auto_register) VALUES ('p', 'home', 'Home', 'generic_oidc', 'client', 'secret', '` + old.URL + `', 0);
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('mom', 'Mom', 'admin', '#fff', 'fam', 'mom');
		INSERT INTO family_members (id, name, role, color, family_id, username) VALUES ('dad', 'Dad', 'parent', '#fff', 'fam', 'dad')`); err != nil {
		t.Fatal(err)
	}
	connectTo(t, database, "p", old.URL, "dad")
	givePassword(t, database, "mom", momsPassword)
	givePassword(t, database, "dad", "dads-own-1")
	router, _ := routerFor(database)
	mom, _ := auth.CreateSession(database, "test-secret", "mom", "user")
	dad, _ := auth.CreateSession(database, "test-secret", "dad", "user")
	signIn := func(name string, service *fakeSignInService) string {
		t.Helper()
		start := send(router, "GET", "/api/auth/oauth/login?provider="+name, "", "")
		expect(t, start, 302, "start at "+name)
		away, _ := url.Parse(start.Header().Get("Location"))
		service.person, service.nonce = "dad", away.Query().Get("nonce")
		back := httptest.NewRequest("GET", "/api/auth/oauth/callback?code=c&state="+away.Query().Get("state"), nil)
		for _, cookie := range start.Result().Cookies() {
			back.AddCookie(cookie)
		}
		done := httptest.NewRecorder()
		router.ServeHTTP(done, back)
		if sessionOf(done) != "" {
			return "signed in"
		}
		return done.Header().Get("Location")
	}
	change := func(body string) *httptest.ResponseRecorder {
		return send(router, "PUT", "/api/admin/oauth-providers/p", `{`+body+`,"currentPassword":"`+momsPassword+`"}`, mom)
	}
	account := func() string { return send(router, "GET", "/api/account", "", dad).Body.String() }
	if to := signIn("home", old); to != "signed in" || !strings.Contains(account(), `"connections":[{"provider":"p"`) {
		t.Fatalf("an account from before issuers were stored: %s", to)
	}
	refused := change(`"issuerUrl":"` + other.URL + `"`)
	if expect(t, refused, 400, "without the secret"); !strings.Contains(refused.Body.String(), "Enter the client secret again") {
		t.Fatalf("says %s", refused.Body)
	}
	expect(t, change(`"issuerUrl":"`+old.URL+`/path"`), 400, "another path on the same server")
	expect(t, change(`"issuerUrl":"`+other.URL+`","clientSecret":"secret"`), 200, "with the secret")
	if to := signIn("home", other); !strings.HasSuffix(to, "/auth/oauth/connect") {
		t.Fatalf("the same person ID at another server: %s", to)
	}
	if users := send(router, "GET", "/api/admin/users", "", mom).Body.String(); !strings.Contains(account(), `"connections":[]`) || !strings.Contains(account(), `"notConnected":[{"name":"home"`) || strings.Contains(users, "providerName") {
		t.Fatalf("Account still says %s", account())
	}

	// It goes back to the old address: its people are still its people.
	expect(t, change(`"issuerUrl":"`+old.URL+`","clientSecret":"secret"`), 200, "back again")
	if to := signIn("home", old); to != "signed in" {
		t.Fatalf("after going back: %s", to)
	}
}
