package oauth

import (
	"fmt"
	"net/url"
	"regexp"
	"strings"
	"sync"

	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

var supportedTypes = map[string]bool{
	"authentik":    true,
	"generic_oidc": true,
}

type PublicProvider struct {
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
}

type Registry struct {
	db  *db.DB
	cfg *config.Config

	mu        sync.RWMutex
	providers map[string]*Provider
}

func NewRegistry(database *db.DB, cfg *config.Config) *Registry {
	return &Registry{
		db:        database,
		cfg:       cfg,
		providers: map[string]*Provider{},
	}
}

func (r *Registry) Load() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.providers = map[string]*Provider{}
	if r.db != nil {
		r.fillInIssuers()
	}
	r.loadFromDB()
	r.loadFromEnv()
	if len(r.providers) == 0 {
		logs.Infof("No OAuth providers configured")
	}
}

func (r *Registry) Reload() {
	r.Load()
}

func (r *Registry) Get(name string) *Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return r.providers[name]
}

// VouchesFor is the provider that an account is connected to, which may have another
// name by now. It is nil when none has the address that the account is tied to.
func (r *Registry) VouchesFor(name, issuer string) *Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	if p := r.providers[name]; p != nil && p.Identity("").Issuer == issuer {
		return p
	}
	for _, p := range r.providers {
		if issuer != "" && p.Identity("").Issuer == issuer {
			return p
		}
	}
	return nil
}

// Configured says whether a provider with this address exists, also one that is turned
// off. Someone connected to one that is gone, or that leads elsewhere, can connect again.
func (r *Registry) Configured(issuer string) bool {
	if r.VouchesFor("", issuer) != nil {
		return true
	}
	var found bool
	err := r.db.QueryRow(`SELECT EXISTS(SELECT 1 FROM oauth_providers WHERE RTRIM(TRIM(issuer_url), '/') = ?)`, issuer).Scan(&found)
	return err != nil || found
}

var notInName = regexp.MustCompile(`[^a-z0-9]+`)

// NewName makes the name that links use from the one on the button. It leaves out the
// name of the provider from the environment, which it would hide, and those of accounts
// whose issuer is not known: they would become accounts of this provider.
func (r *Registry) NewName(displayName string) (string, error) {
	base := notInName.ReplaceAllString(strings.ToLower(displayName), "-")
	base = strings.Trim(base[:min(len(base), 40)], "-")
	if base == "" {
		base = "sso"
	}
	taken := map[string]bool{}
	if r.cfg != nil {
		taken[strings.ToLower(r.cfg.OAuthProvider)] = true
	}
	rows, err := r.db.Query(`SELECT LOWER(name) FROM oauth_providers
		UNION SELECT LOWER(oauth_provider) FROM family_members WHERE COALESCE(oauth_provider, '') != '' AND oauth_issuer = ''`)
	if err != nil {
		return "", err
	}
	defer rows.Close()
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return "", err
		}
		taken[name] = true
	}
	name := base
	for n := 2; taken[name]; n++ {
		name = fmt.Sprintf("%s-%d", base, n)
	}
	return name, rows.Err()
}

// fillInIssuers ties accounts from before issuers were stored to the one that their
// provider has now.
func (r *Registry) fillInIssuers() {
	issuers := map[string]string{}
	if r.cfg != nil && r.cfg.OAuthProvider != "" && r.cfg.OAuthIssuerURL != "" {
		issuers[r.cfg.OAuthProvider] = r.cfg.OAuthIssuerURL
	}
	rows, err := r.db.Query(`SELECT name, issuer_url FROM oauth_providers`)
	if err != nil {
		logs.Warnf("read the OAuth providers: %v", err)
		return
	}
	for rows.Next() {
		var name, issuer string
		if rows.Scan(&name, &issuer) == nil {
			issuers[name] = issuer
		}
	}
	rows.Close()
	for name, issuer := range issuers {
		if _, err := r.db.Exec(`UPDATE family_members SET oauth_issuer = ? WHERE oauth_provider = ? AND oauth_issuer = '' AND COALESCE(oauth_provider_id, '') != ''`, SameIssuer(issuer), name); err != nil {
			logs.Warnf("tie accounts to OAuth provider '%s': %v", name, err)
		}
	}
}

func (r *Registry) Enabled() bool {
	r.mu.RLock()
	defer r.mu.RUnlock()
	return len(r.providers) > 0
}

func (r *Registry) PublicList() []PublicProvider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]PublicProvider, 0, len(r.providers))
	for _, p := range r.providers {
		out = append(out, PublicProvider{Name: p.Name(), DisplayName: p.DisplayName()})
	}
	return out
}

func (r *Registry) AllowLocalLogin() bool {
	if r.cfg == nil {
		return true
	}
	return r.cfg.OAuthAllowLocalLogin
}

func (r *Registry) loadFromDB() {
	if r.db == nil {
		return
	}
	rows, err := r.db.Query(`
		SELECT name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register
		FROM oauth_providers WHERE enabled = 1`)
	if err != nil {
		logs.Warnf("Could not load OAuth providers from DB, falling back to env: %v", err)
		return
	}
	defer rows.Close()

	for rows.Next() {
		var name, displayName, providerType, clientID, clientSecret, issuerURL, scopes string
		var autoRegister bool
		if err := rows.Scan(&name, &displayName, &providerType, &clientID, r.db.Secret(&clientSecret), &issuerURL, &scopes, &autoRegister); err != nil {
			continue
		}
		p, err := providerFromFields(name, displayName, providerType, clientID, clientSecret, issuerURL, scopes, autoRegister)
		if err != nil {
			logs.Warnf("OAuth provider '%s': %v, skipping", name, err)
			continue
		}
		r.providers[p.Name()] = p
		logs.Infof("Registered OAuth provider: %s (%s)", p.Name(), p.DisplayName())
	}
}

func (r *Registry) loadFromEnv() {
	if r.cfg == nil {
		return
	}
	providerType := r.cfg.OAuthProvider
	if providerType == "" {
		return
	}
	if _, exists := r.providers[providerType]; exists {
		return
	}
	p, err := providerFromFields(
		providerType,
		r.cfg.OAuthDisplayName,
		providerType,
		r.cfg.OAuthClientID,
		r.cfg.OAuthClientSecret,
		r.cfg.OAuthIssuerURL,
		r.cfg.OAuthScopes,
		r.cfg.OAuthAutoRegister,
	)
	if err != nil {
		logs.Warnf("env-var OAuth: %v", err)
		return
	}
	r.providers[p.Name()] = p
	logs.Infof("Registered OAuth provider from env: %s (%s)", p.Name(), p.DisplayName())
}

func providerFromFields(name, displayName, providerType, clientID, clientSecret, issuerURL, scopes string, autoRegister bool) (*Provider, error) {
	name = strings.TrimSpace(name)
	providerType = strings.ToLower(strings.TrimSpace(providerType))
	clientID = strings.TrimSpace(clientID)
	issuerURL = strings.TrimSpace(issuerURL)
	if name == "" || clientID == "" || clientSecret == "" || issuerURL == "" {
		return nil, fmt.Errorf("missing required fields")
	}
	if !supportedTypes[providerType] {
		return nil, fmt.Errorf("unsupported type '%s' (use authentik or generic_oidc)", providerType)
	}
	if _, err := url.ParseRequestURI(issuerURL); err != nil {
		return nil, fmt.Errorf("invalid issuer URL")
	}
	return NewProvider(ProviderConfig{
		Name:         name,
		DisplayName:  displayName,
		ProviderType: providerType,
		ClientID:     clientID,
		ClientSecret: clientSecret,
		IssuerURL:    issuerURL,
		Scopes:       splitScopes(scopes),
		AutoRegister: autoRegister,
	}), nil
}

func splitScopes(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return []string{"openid", "profile", "email"}
	}
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	for _, p := range parts {
		if s := strings.TrimSpace(p); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func SupportedType(providerType string) bool {
	return supportedTypes[strings.ToLower(strings.TrimSpace(providerType))]
}
