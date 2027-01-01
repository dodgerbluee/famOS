package api

import (
	"database/sql"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type OAuthAdminHandler struct {
	db       *db.DB
	registry *oauth.Registry
	logins   *signInLimiter
}

func NewOAuthAdminHandler(database *db.DB, registry *oauth.Registry, logins *signInLimiter) *OAuthAdminHandler {
	return &OAuthAdminHandler{db: database, registry: registry, logins: logins}
}

type oauthProviderRow struct {
	ID           string
	Name         string
	DisplayName  string
	ProviderType string
	ClientID     string
	ClientSecret string
	IssuerURL    string
	Scopes       string
	AutoRegister bool
	Enabled      bool
	CreatedAt    string
	UpdatedAt    string
	// Connected is how many people sign in with it, and Stranded how many of them
	// have no other way in.
	Connected, Stranded int
}

func shapeProvider(row oauthProviderRow) map[string]any {
	return map[string]any{
		"id":              row.ID,
		"name":            row.Name,
		"displayName":     row.DisplayName,
		"providerType":    row.ProviderType,
		"clientId":        row.ClientID,
		"issuerUrl":       row.IssuerURL,
		"scopes":          row.Scopes,
		"autoRegister":    row.AutoRegister,
		"enabled":         row.Enabled,
		"createdAt":       row.CreatedAt,
		"updatedAt":       row.UpdatedAt,
		"hasClientSecret": row.ClientSecret != "",
		"connected":       row.Connected,
		"stranded":        row.Stranded,
	}
}

func (h *OAuthAdminHandler) List(w http.ResponseWriter, r *http.Request) {
	people, stranded, err := h.registry.Connected(h.db)
	if err != nil {
		logs.Errorf("count single sign-on connections: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to list providers")
		return
	}
	rows, err := h.db.Query(`
		SELECT id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes,
		       auto_register, enabled, created_at, updated_at
		FROM oauth_providers ORDER BY created_at, rowid`)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list providers")
		return
	}
	defer rows.Close()

	out := []map[string]any{}
	for rows.Next() {
		var row oauthProviderRow
		if err := h.scan(rows, &row); err != nil {
			continue
		}
		row.Connected, row.Stranded = people[row.ID], stranded[row.ID]
		out = append(out, shapeProvider(row))
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *OAuthAdminHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name         string `json:"name"`
		DisplayName  string `json:"displayName"`
		ProviderType string `json:"providerType"`
		ClientID     string `json:"clientId"`
		ClientSecret string `json:"clientSecret"`
		IssuerURL    string `json:"issuerUrl"`
		Scopes       string `json:"scopes"`
		AutoRegister *bool  `json:"autoRegister"`
		Enabled      *bool  `json:"enabled"`
		// CurrentPassword is that of the admin: whoever runs a provider decides who
		// signs in with it, admins included.
		CurrentPassword string `json:"currentPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	name := strings.TrimSpace(req.Name)
	displayName := strings.TrimSpace(req.DisplayName)
	providerType := strings.ToLower(strings.TrimSpace(req.ProviderType))
	clientID := strings.TrimSpace(req.ClientID)
	issuerURL := strings.TrimSpace(req.IssuerURL)
	scopes := strings.TrimSpace(req.Scopes)
	if scopes == "" {
		scopes = "openid,profile,email"
	}
	if displayName == "" {
		writeError(w, http.StatusBadRequest, "displayName is required")
		return
	}
	if providerType == "" {
		providerType = "generic_oidc"
	}
	if !oauth.SupportedType(providerType) {
		writeError(w, http.StatusBadRequest, "providerType must be one of: authentik, generic_oidc")
		return
	}
	if clientID == "" {
		writeError(w, http.StatusBadRequest, "clientId is required")
		return
	}
	if req.ClientSecret == "" {
		writeError(w, http.StatusBadRequest, "clientSecret is required")
		return
	}
	if _, err := url.ParseRequestURI(issuerURL); err != nil {
		writeError(w, http.StatusBadRequest, "issuerUrl must be a valid URL")
		return
	}

	if !confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}

	autoRegister := false
	if req.AutoRegister != nil {
		autoRegister = *req.AutoRegister
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create provider")
		return
	}
	defer tx.Rollback()
	// Links use it, so it never changes, whatever the button says later.
	name, err = h.registry.NewName(tx, name, displayName)
	if errors.Is(err, oauth.ErrNameTaken) || errors.Is(err, oauth.ErrButtonNameTaken) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	id := uuid.New().String()
	now := time.Now().UTC().Format(time.RFC3339)
	if err == nil {
		_, err = tx.Exec(`
		INSERT INTO oauth_providers
			(id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes, auto_register, enabled, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, name, displayName, providerType, clientID, h.db.Seal(req.ClientSecret), issuerURL, scopes, autoRegister, enabled, now, now)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		logs.Errorf("add a sign-in provider: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to create provider")
		return
	}

	h.registry.Reload()
	row, err := h.getProvider(id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "provider created but failed to load")
		return
	}
	writeJSON(w, http.StatusCreated, shapeProvider(*row))
}

// onlyWayIn refuses an admin who would lock themselves out by removing a provider or turning it off.
const onlyWayIn = "This is your only way to sign in. Ask another admin to set a password for you under Admin > Users first, or run reset-password on the server."

func (h *OAuthAdminHandler) Update(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	existing, err := h.getProvider(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}

	var req struct {
		DisplayName  *string `json:"displayName"`
		ProviderType *string `json:"providerType"`
		ClientID     *string `json:"clientId"`
		ClientSecret *string `json:"clientSecret"`
		IssuerURL    *string `json:"issuerUrl"`
		Scopes       *string `json:"scopes"`
		AutoRegister *bool   `json:"autoRegister"`
		Enabled      *bool   `json:"enabled"`
		// CurrentPassword is needed for another client, secret or address, and to turn it on.
		CurrentPassword string `json:"currentPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}

	displayName := existing.DisplayName
	if req.DisplayName != nil {
		displayName = strings.TrimSpace(*req.DisplayName)
	}
	if displayName != existing.DisplayName {
		if displayName == "" {
			writeError(w, http.StatusBadRequest, "displayName is required")
			return
		}
		if err := h.registry.CheckButtonName(h.db, id, displayName); errors.Is(err, oauth.ErrButtonNameTaken) {
			writeError(w, http.StatusConflict, err.Error())
			return
		} else if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to update provider")
			return
		}
	}
	providerType := existing.ProviderType
	if req.ProviderType != nil {
		providerType = strings.ToLower(strings.TrimSpace(*req.ProviderType))
		if !oauth.SupportedType(providerType) {
			writeError(w, http.StatusBadRequest, "providerType must be one of: authentik, generic_oidc")
			return
		}
	}
	clientID := existing.ClientID
	if req.ClientID != nil {
		clientID = strings.TrimSpace(*req.ClientID)
	}
	clientSecret := existing.ClientSecret
	if req.ClientSecret != nil && *req.ClientSecret != "" {
		clientSecret = *req.ClientSecret
	}
	issuerURL := existing.IssuerURL
	if req.IssuerURL != nil {
		issuerURL = strings.TrimSpace(*req.IssuerURL)
		if _, err := url.ParseRequestURI(issuerURL); err != nil {
			writeError(w, http.StatusBadRequest, "issuerUrl must be a valid URL")
			return
		}
	}
	// The saved secret never goes to another address. Accounts are tied to the address
	// too, so a new one disconnects everyone until they connect again.
	if oauth.SameIssuer(issuerURL) != oauth.SameIssuer(existing.IssuerURL) && (req.ClientSecret == nil || *req.ClientSecret == "") {
		writeError(w, http.StatusBadRequest, "Enter the client secret again, because the address changed")
		return
	}
	scopes := existing.Scopes
	if req.Scopes != nil {
		scopes = strings.TrimSpace(*req.Scopes)
	}
	autoRegister := existing.AutoRegister
	if req.AutoRegister != nil {
		autoRegister = *req.AutoRegister
	}
	enabled := existing.Enabled
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	letsOthersIn := providerType != existing.ProviderType || clientID != existing.ClientID || clientSecret != existing.ClientSecret ||
		issuerURL != existing.IssuerURL || (enabled && !existing.Enabled)
	if letsOthersIn && !confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}

	failed := func(err error) {
		logs.Errorf("change a sign-in provider: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to update provider")
	}
	tx, err := h.db.Begin()
	if err != nil {
		failed(err)
		return
	}
	defer tx.Rollback()
	if existing.Enabled && !enabled {
		if only, err := h.registry.OnlyWayIn(tx, auth.UserFromContext(r.Context()).MemberID, id); err != nil {
			failed(err)
			return
		} else if only {
			writeError(w, http.StatusConflict, onlyWayIn)
			return
		}
	}

	now := time.Now().UTC().Format(time.RFC3339)
	_, err = tx.Exec(`
		UPDATE oauth_providers SET
			display_name = ?, provider_type = ?, client_id = ?, client_secret = ?,
			issuer_url = ?, scopes = ?, auto_register = ?, enabled = ?, updated_at = ?
		WHERE id = ?`,
		displayName, providerType, clientID, h.db.Seal(clientSecret), issuerURL, scopes, autoRegister, enabled, now, id)
	if err == nil && (!enabled || oauth.SameIssuer(issuerURL) != oauth.SameIssuer(existing.IssuerURL)) {
		err = oauth.EndUnfinished(tx, id)
	}
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		failed(err)
		return
	}

	h.registry.Reload()
	row, err := h.getProvider(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}
	writeJSON(w, http.StatusOK, shapeProvider(*row))
}

// Delete removes a provider and everyone's connection to it. Adding it again connects
// nobody. Accounts, passwords and open sessions stay.
func (h *OAuthAdminHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id, admin := chi.URLParam(r, "id"), auth.UserFromContext(r.Context())
	failed := func(err error) {
		logs.Errorf("remove a sign-in provider: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to delete provider")
	}
	existing, err := h.getProvider(id)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}
	if err != nil {
		failed(err)
		return
	}
	tx, err := h.db.Begin()
	if err != nil {
		failed(err)
		return
	}
	defer tx.Rollback()
	if only, err := h.registry.OnlyWayIn(tx, admin.MemberID, id); err != nil {
		failed(err)
		return
	} else if only {
		writeError(w, http.StatusConflict, onlyWayIn)
		return
	}
	connections, found, err := oauth.RemoveProvider(tx, id)
	if err == nil && found {
		err = tx.Commit()
	}
	if err != nil {
		failed(err)
		return
	}
	if !found {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}
	h.registry.Reload()
	logs.Infof("%s removed the sign-in provider %s, and %d connections to it were deleted", admin.Name, existing.DisplayName, connections)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *OAuthAdminHandler) getProvider(id string) (*oauthProviderRow, error) {
	row := h.db.QueryRow(`
		SELECT id, name, display_name, provider_type, client_id, client_secret, issuer_url, scopes,
		       auto_register, enabled, created_at, updated_at
		FROM oauth_providers WHERE id = ?`, id)
	var out oauthProviderRow
	if err := h.scan(row, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

type providerScanner interface {
	Scan(dest ...any) error
}

func (h *OAuthAdminHandler) scan(s providerScanner, out *oauthProviderRow) error {
	return s.Scan(
		&out.ID, &out.Name, &out.DisplayName, &out.ProviderType, &out.ClientID, h.db.Secret(&out.ClientSecret),
		&out.IssuerURL, &out.Scopes, &out.AutoRegister, &out.Enabled, &out.CreatedAt, &out.UpdatedAt,
	)
}
