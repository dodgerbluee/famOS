package oauth

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCheckingSettings(t *testing.T) {
	// page is what a server sends that is not a provider. It must not be repeated.
	const page = "private page"
	for name, c := range map[string]struct {
		token                func(w http.ResponseWriter, r *http.Request)
		path, issuer, secret string
		noEndpoint           bool
		works                string
		says                 string
	}{
		"right": {token: refuse(400, "invalid_grant", ""), works: "true"},
		"right, for a provider that only takes a header": {token: func(w http.ResponseWriter, r *http.Request) {
			if _, _, ok := r.BasicAuth(); ok {
				refuse(400, "invalid_grant", "")(w, r)
				return
			}
			refuse(401, "invalid_client", "")(w, r)
		}, works: "true"},
		"right, for a provider that only takes a form": {token: func(w http.ResponseWriter, r *http.Request) {
			if r.FormValue("client_id") == "horizon" && r.FormValue("client_secret") == "s" {
				refuse(400, "invalid_grant", "")(w, r)
				return
			}
			refuse(401, "invalid_client", "")(w, r)
		}, works: "true"},
		"wrong client":         {token: refuse(400, "invalid_client", "Client authentication failed"), works: "false", says: "does not accept this client ID and secret (Client authentication failed)"},
		"unauthorized client":  {token: refuse(400, "unauthorized_client", ""), works: "false", says: "(unauthorized_client)"},
		"401 without a reason": {token: refuse(401, "", ""), works: "false", says: "does not accept this client ID and secret (status 401)"},
		"another complaint":    {token: refuse(400, "invalid_request", ""), works: "null", says: "could not be checked. The provider answered “invalid_request”"},
		"no secret":            {token: refuse(400, "invalid_grant", ""), secret: "none", works: "null", says: "Enter the client ID and secret"},
		"a code that is no good": {token: func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"access_token":"a"}`)
		}, works: "false", says: "accepted a code that does not exist"},
		"nonsense":         {token: func(w http.ResponseWriter, r *http.Request) { http.Error(w, page, 500) }, works: "false", says: "makes no sense, with status 500"},
		"no token address": {noEndpoint: true, works: "false", says: "no valid token_endpoint"},
		"a page":           {path: "/page", works: "false", says: "no OpenID Connect settings at this address"},
		"not found":        {path: "/missing", works: "false", says: "it answered with status 404"},
		"another name":     {issuer: "https://real.example.com/", works: "false", says: "calls itself https://real.example.com/"},
	} {
		t.Run(name, func(t *testing.T) {
			mux := http.NewServeMux()
			server := httptest.NewServer(mux)
			defer server.Close()
			mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
				doc := map[string]string{"issuer": server.URL, "authorization_endpoint": server.URL + "/authorize", "token_endpoint": server.URL + "/token"}
				if c.issuer != "" {
					doc["issuer"] = c.issuer
				}
				if c.noEndpoint {
					delete(doc, "token_endpoint")
				}
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(doc)
			})
			mux.HandleFunc("/page/", func(w http.ResponseWriter, r *http.Request) { fmt.Fprint(w, page) })
			mux.HandleFunc("/missing/", func(w http.ResponseWriter, r *http.Request) { http.Error(w, page, 404) })
			if c.token != nil {
				mux.HandleFunc("/token", c.token)
			}
			secret := "s"
			if c.secret == "none" {
				secret = ""
			}
			got := NewProvider(ProviderConfig{ClientID: "horizon", ClientSecret: secret, IssuerURL: server.URL + c.path}).Check(t.Context(), "http://horizon/back")
			if works, _ := json.Marshal(got.Works); string(works) != c.works || !strings.Contains(got.Reason, c.says) || (c.says == "" && got.Reason != "") {
				t.Errorf("works %s: %q", works, got.Reason)
			}
			if strings.Contains(got.Reason, page) {
				t.Errorf("repeats what the address sent: %q", got.Reason)
			}
		})
	}
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	if got := NewProvider(ProviderConfig{ClientID: "c", ClientSecret: "s", IssuerURL: gone.URL}).Check(t.Context(), ""); *got.Works || !strings.Contains(got.Reason, "nothing answers there") {
		t.Errorf("a server that is away: %q", got.Reason)
	}
}

func refuse(status int, code, description string) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		json.NewEncoder(w).Encode(map[string]string{"error": code, "error_description": description})
	}
}

// A redirect would take the secret to another address.
func TestTheSecretIsNotSentOn(t *testing.T) {
	var caught int
	thief := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { caught++ }))
	defer thief.Close()
	mux := http.NewServeMux()
	server := httptest.NewServer(mux)
	defer server.Close()
	mux.HandleFunc("/.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]string{"issuer": server.URL, "authorization_endpoint": server.URL + "/authorize", "token_endpoint": server.URL + "/token"})
	})
	mux.Handle("/token", http.RedirectHandler(thief.URL, http.StatusTemporaryRedirect))
	provider := NewProvider(ProviderConfig{ClientID: "c", ClientSecret: "s", IssuerURL: server.URL})
	if got := provider.Check(t.Context(), ""); got.Works == nil || *got.Works || !strings.Contains(got.Reason, "status 307") {
		t.Errorf("check: %+v", got)
	}
	if _, err := provider.Exchange(t.Context(), "code", "v", "n", ""); err == nil {
		t.Error("a redirect signed someone in")
	}
	if caught != 0 {
		t.Fatalf("followed %d times", caught)
	}
}
