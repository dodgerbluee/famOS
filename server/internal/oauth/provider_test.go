package oauth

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

	"github.com/dodgerbluee/famOS/server/internal/config"
)

// fakeIssuer is a small sign-in provider. change edits what it signs.
type fakeIssuer struct {
	*httptest.Server
	key      *rsa.PrivateKey
	change   func(claims map[string]any)
	userInfo map[string]any
	noToken  bool
	verifier string
}

func newIssuer(t *testing.T) *fakeIssuer {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeIssuer{key: key, change: func(map[string]any) {}, userInfo: map[string]any{"sub": "42", "preferred_username": "robin", "name": "Robin"}}
	answer := func(w http.ResponseWriter, value any) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(value)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		answer(w, map[string]any{"issuer": f.URL, "authorization_endpoint": f.URL + "/authorize", "token_endpoint": f.URL + "/token",
			"jwks_uri": f.URL + "/keys", "userinfo_endpoint": f.URL + "/me", "id_token_signing_alg_values_supported": []string{"RS256"}})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		answer(w, map[string]any{"keys": []any{map[string]any{"kty": "RSA", "alg": "RS256", "use": "sig", "kid": "1",
			"n": encode(key.N.Bytes()), "e": encode(big.NewInt(int64(key.E)).Bytes())}}})
	})
	mux.HandleFunc("/token", func(w http.ResponseWriter, r *http.Request) {
		f.verifier = r.FormValue("code_verifier")
		if r.FormValue("code") != "good" {
			http.Error(w, `{"error":"invalid_grant"}`, http.StatusBadRequest)
			return
		}
		claims := map[string]any{"iss": f.URL, "aud": "horizon", "sub": "42", "nonce": "n1", "iat": time.Now().Unix(), "exp": time.Now().Add(time.Minute).Unix()}
		f.change(claims)
		result := map[string]any{"access_token": "a", "token_type": "Bearer", "id_token": f.sign(claims)}
		if f.noToken {
			delete(result, "id_token")
		}
		answer(w, result)
	})
	mux.HandleFunc("/me", func(w http.ResponseWriter, r *http.Request) { answer(w, f.userInfo) })
	f.Server = httptest.NewServer(mux)
	t.Cleanup(f.Close)
	return f
}

func encode(data []byte) string { return base64.RawURLEncoding.EncodeToString(data) }

func (f *fakeIssuer) sign(claims map[string]any) string {
	body, _ := json.Marshal(claims)
	text := encode([]byte(`{"alg":"RS256","kid":"1"}`)) + "." + encode(body)
	sum := sha256.Sum256([]byte(text))
	signature, _ := rsa.SignPKCS1v15(rand.Reader, f.key, crypto.SHA256, sum[:])
	return text + "." + encode(signature)
}

func (f *fakeIssuer) provider() *Provider {
	return NewProvider(ProviderConfig{Name: "home", ProviderType: "generic_oidc", ClientID: "horizon", ClientSecret: "s", IssuerURL: f.URL})
}

func TestSigningInWithAProvider(t *testing.T) {
	issuer := newIssuer(t)
	address, err := issuer.provider().AuthorizationURL(t.Context(), "state1", "challenge1", "n1", "http://horizon/back")
	if err != nil {
		t.Fatal(err)
	}
	parsed, _ := url.Parse(address)
	for key, want := range map[string]string{"state": "state1", "code_challenge": "challenge1", "code_challenge_method": "S256", "nonce": "n1",
		"redirect_uri": "http://horizon/back", "client_id": "horizon", "scope": "openid profile email"} {
		if got := parsed.Query().Get(key); got != want {
			t.Errorf("%s is %q, want %q", key, got, want)
		}
	}
	user, err := issuer.provider().Exchange(t.Context(), "good", "verifier1", "n1", "http://horizon/back")
	if err != nil || user.ID != "42" || user.Username != "robin" || issuer.verifier != "verifier1" {
		t.Fatalf("%+v, %v", user, err)
	}
}

func TestAnswersThatProveNothingAreRefused(t *testing.T) {
	for name, spoil := range map[string]func(f *fakeIssuer){
		"another sign-in's nonce": func(f *fakeIssuer) { f.change = func(c map[string]any) { c["nonce"] = "n2" } },
		"for another app":         func(f *fakeIssuer) { f.change = func(c map[string]any) { c["aud"] = "other" } },
		"from another issuer":     func(f *fakeIssuer) { f.change = func(c map[string]any) { c["iss"] = "http://other" } },
		"expired": func(f *fakeIssuer) {
			f.change = func(c map[string]any) { c["exp"] = time.Now().Add(-time.Hour).Unix() }
		},
		"no signed token":         func(f *fakeIssuer) { f.noToken = true },
		"someone else's details":  func(f *fakeIssuer) { f.userInfo["sub"] = "43" },
		"signed with another key": func(f *fakeIssuer) { f.key, _ = rsa.GenerateKey(rand.Reader, 2048) },
	} {
		issuer := newIssuer(t)
		spoil(issuer)
		if user, err := issuer.provider().Exchange(t.Context(), "good", "v", "n1", "http://horizon/back"); err == nil {
			t.Errorf("%s: signed in as %+v", name, user)
		}
	}
	issuer := newIssuer(t)
	if _, err := issuer.provider().Exchange(t.Context(), "used", "v", "n1", "http://horizon/back"); err == nil {
		t.Error("a refused code signed someone in")
	}
	issuer.Close()
	if _, err := issuer.provider().AuthorizationURL(t.Context(), "s", "c", "n", "http://horizon/back"); err == nil || !strings.Contains(err.Error(), "unavailable") {
		t.Errorf("a provider that is away: %v", err)
	}
}

func TestProvidersComeFromSettingsAndTheEnvironment(t *testing.T) {
	database := testDB(t)
	add := func(id, kind, issuer string, enabled bool) {
		t.Helper()
		if _, err := database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register, enabled, created_at, updated_at)
			VALUES (?1, ?1, '', ?2, 'c', 's', ?3, 'openid, email', 1, ?4, '', '')`, id, kind, issuer, enabled); err != nil {
			t.Fatal(err)
		}
	}
	add("home", "generic_oidc", "https://id.example.com", true)
	database.Exec(`UPDATE oauth_providers SET scopes = 'email, groups' WHERE id = 'home'`)
	add("off", "generic_oidc", "https://id.example.com", false)
	add("odd", "carrier_pigeon", "https://id.example.com", true)
	add("broken", "generic_oidc", "not an address", true)
	registry := NewRegistry(database, &config.Config{OAuthProvider: "authentik", OAuthClientID: "c", OAuthClientSecret: "s", OAuthIssuerURL: "https://auth.example.com", OAuthAllowLocalLogin: true})
	if registry.Enabled() {
		t.Fatal("enabled before loading")
	}
	registry.Load()
	if list := registry.PublicList(); len(list) != 2 || !registry.Enabled() || !registry.AllowLocalLogin() {
		t.Fatalf("providers: %+v", list)
	}
	home := registry.Get("home")
	if home == nil || !home.AutoRegister() || home.DisplayName() == "" || home.Type() != "generic_oidc" || strings.Join(home.cfg.Scopes, " ") != "openid email groups" {
		t.Fatalf("home: %+v", home)
	}
	if env := registry.Get("authentik"); env == nil || env.IssuerURL() != "https://auth.example.com" || env.ClientID() != "c" {
		t.Fatalf("from the environment: %+v", env)
	}
	database.Exec(`DELETE FROM oauth_providers WHERE id = 'home'`)
	if registry.Reload(); registry.Get("home") != nil {
		t.Fatal("a removed provider still works")
	}
	if NewRegistry(database, nil).AllowLocalLogin() != true || SupportedType(" Authentik ") != true || SupportedType("x") {
		t.Fatal("defaults")
	}
}

func TestNamesOfNewProviders(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	registry := NewRegistry(database, &config.Config{OAuthProvider: "authentik"})
	if _, err := database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url) VALUES ('1', 'home-login', 'x', 'generic_oidc', 'c', 's', 'https://a.example.com');
		INSERT INTO family_members (id, name, role, color, family_id, oauth_provider, oauth_issuer, oauth_provider_id) VALUES
			('old', 'Old', 'parent', '#fff', '` + familyID + `', 'work', '', '1'),
			('known', 'Known', 'parent', '#fff', '` + familyID + `', 'school', 'https://s.example.com', '1')`); err != nil {
		t.Fatal(err)
	}
	for button, want := range map[string]string{
		"Google":                  "google",
		"  Été & Co. ":            "t-co",
		"家":                       "sso",
		"Home login":              "home-login-2",
		"Authentik":               "authentik-2", // the environment has that one
		"Work":                    "work-2",      // nobody knows which server its account was from
		"School":                  "school",      // that account is tied to its own server
		strings.Repeat("ab ", 30): strings.Repeat("ab-", 13) + "a",
	} {
		if got, err := registry.NewName(button); err != nil || got != want {
			t.Errorf("%q is called %q, want %q (%v)", button, got, want, err)
		}
	}
}

// Before issuers were stored, an account was tied to the name of its provider.
func TestOlderAccountsGetTheIssuerOfTheirProvider(t *testing.T) {
	database := testDB(t)
	familyID := seedFamily(t, database)
	if _, err := database.Exec(`INSERT INTO oauth_providers (id, name, display_name, provider_type, client_id, client_secret, issuer_url, enabled) VALUES ('1', 'home', 'x', 'generic_oidc', 'c', 's', 'https://a.example.com/', 0);
		INSERT INTO family_members (id, name, role, color, family_id, oauth_provider, oauth_provider_id) VALUES
			('dad', 'Dad', 'parent', '#fff', '` + familyID + `', 'home', '7'), ('aunt', 'Aunt', 'parent', '#fff', '` + familyID + `', 'authentik', '7'),
			('gone', 'Gone', 'parent', '#fff', '` + familyID + `', 'removed', '7')`); err != nil {
		t.Fatal(err)
	}
	registry := NewRegistry(database, &config.Config{OAuthProvider: "authentik", OAuthIssuerURL: "https://env.example.com"})
	registry.Load()
	who := func(provider, issuer string) string {
		member, err := GetMemberByIdentity(database, Identity{provider, issuer, "7"})
		if err != nil {
			t.Fatal(err)
		}
		if member == nil {
			return ""
		}
		return member.ID
	}
	if who("home", "https://a.example.com") != "dad" || who("authentik", "https://env.example.com") != "aunt" || who("removed", "") != "" {
		t.Fatal("accounts are tied to the wrong server")
	}
	// A new address does not take them along.
	database.Exec(`UPDATE oauth_providers SET issuer_url = 'https://b.example.com'`)
	registry.Reload()
	if who("home", "https://b.example.com") != "" || who("any-name", "https://a.example.com") != "dad" {
		t.Fatal("accounts moved to another server")
	}
}
