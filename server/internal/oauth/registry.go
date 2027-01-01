package oauth

import (
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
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

	mu sync.RWMutex
	// providers are those that are on, in the order in which they were added.
	providers []*Provider
}

func NewRegistry(database *db.DB, cfg *config.Config) *Registry {
	return &Registry{
		db:  database,
		cfg: cfg,
	}
}

func (r *Registry) Load() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.providers = nil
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
	return r.find(func(p *Provider) bool { return p.Name() == name })
}

// ByID finds a provider by the ID of its row, or the one from the environment.
func (r *Registry) ByID(id string) *Provider {
	return r.find(func(p *Provider) bool { return p.ID() == id })
}

func (r *Registry) find(is func(*Provider) bool) *Provider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	for _, p := range r.providers {
		if is(p) {
			return p
		}
	}
	return nil
}

// NotConnected are the providers that someone with these connections can still connect.
func (r *Registry) NotConnected(connections []Connection) []PublicProvider {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := []PublicProvider{}
	for _, p := range r.providers {
		if !slices.ContainsFunc(connections, func(c Connection) bool { return c.Provider == p.ID() }) {
			out = append(out, PublicProvider{Name: p.Name(), DisplayName: p.DisplayName()})
		}
	}
	return out
}

var (
	notInName = regexp.MustCompile(`[^a-z0-9]+`)

	ErrNameTaken       = errors.New("a provider with this name already exists")
	ErrButtonNameTaken = errors.New("another provider already has this name on its button")
)

// NewName checks the name on the button of a new provider, and the name that links use.
// Without one, it makes that from the button. The provider from the environment counts
// too, because it would be hidden.
func (r *Registry) NewName(q queryer, name, displayName string) (string, error) {
	taken, err := r.names(q, "")
	if err != nil {
		return "", err
	}
	if taken.buttons[strings.ToLower(displayName)] {
		return "", ErrButtonNameTaken
	}
	if name != "" {
		if taken.names[strings.ToLower(name)] {
			return "", ErrNameTaken
		}
		return name, nil
	}
	base := notInName.ReplaceAllString(strings.ToLower(displayName), "-")
	base = strings.Trim(base[:min(len(base), 40)], "-")
	if base == "" {
		base = "sso"
	}
	name = base
	for n := 2; taken.names[name]; n++ {
		name = fmt.Sprintf("%s-%d", base, n)
	}
	return name, nil
}

// CheckButtonName is for another name on the button of a provider that is there already.
func (r *Registry) CheckButtonName(q queryer, id, displayName string) error {
	taken, err := r.names(q, id)
	if err == nil && taken.buttons[strings.ToLower(displayName)] {
		err = ErrButtonNameTaken
	}
	return err
}

type takenNames struct{ names, buttons map[string]bool }

// names has those of every provider but one, in lower case.
func (r *Registry) names(q queryer, except string) (takenNames, error) {
	taken := takenNames{map[string]bool{}, map[string]bool{}}
	if r.cfg != nil && r.cfg.OAuthProvider != "" {
		taken.names[strings.ToLower(r.cfg.OAuthProvider)] = true
		taken.buttons[strings.ToLower(strings.TrimSpace(DefaultDisplayName(r.cfg.OAuthProvider, r.cfg.OAuthDisplayName)))] = true
	}
	rows, err := q.Query(`SELECT name, display_name FROM oauth_providers WHERE id != ?`, except)
	if err != nil {
		return taken, err
	}
	defer rows.Close()
	for rows.Next() {
		var name, button string
		if err := rows.Scan(&name, &button); err != nil {
			return taken, err
		}
		taken.names[strings.ToLower(name)] = true
		taken.buttons[strings.ToLower(strings.TrimSpace(button))] = true
	}
	return taken, rows.Err()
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

// FromServer is the provider from the environment while it is used, or nil.
func (r *Registry) FromServer() *PublicProvider {
	p := r.ByID(EnvironmentID)
	if p == nil {
		return nil
	}
	return &PublicProvider{Name: p.Name(), DisplayName: p.DisplayName()}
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
		SELECT id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register
		FROM oauth_providers WHERE enabled = 1 ORDER BY created_at, rowid`)
	if err != nil {
		logs.Warnf("Could not load OAuth providers from DB, falling back to env: %v", err)
		return
	}
	defer rows.Close()

	for rows.Next() {
		var id, name, displayName, providerType, clientID, clientSecret, issuerURL, scopes string
		var autoRegister bool
		if err := rows.Scan(&id, &name, &displayName, &providerType, &clientID, r.db.Secret(&clientSecret), &issuerURL, &scopes, &autoRegister); err != nil {
			continue
		}
		p, err := providerFromFields(id, name, displayName, providerType, clientID, clientSecret, issuerURL, scopes, autoRegister)
		if err != nil {
			logs.Warnf("OAuth provider '%s': %v, skipping", name, err)
			continue
		}
		r.providers = append(r.providers, p)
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
	if slices.ContainsFunc(r.providers, func(p *Provider) bool { return p.Name() == providerType }) {
		return
	}
	p, err := providerFromFields(
		EnvironmentID,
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
	r.providers = append(r.providers, p)
	logs.Infof("Registered OAuth provider from env: %s (%s)", p.Name(), p.DisplayName())
}

func providerFromFields(id, name, displayName, providerType, clientID, clientSecret, issuerURL, scopes string, autoRegister bool) (*Provider, error) {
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
		ID:           id,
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
