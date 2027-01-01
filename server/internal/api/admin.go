package api

import (
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/go-chi/chi/v5"
)

type adminUser struct {
	ID           string             `json:"id"`
	Name         string             `json:"name"`
	Role         string             `json:"role"`
	Username     string             `json:"username"`
	Email        string             `json:"email"`
	Color        string             `json:"color"`
	AvatarURL    string             `json:"avatarUrl"`
	Disabled     bool               `json:"disabled"`
	HasPassword  bool               `json:"hasPassword"`
	Connections  []oauth.Connection `json:"connections"`
	LastSignInAt *string            `json:"lastSignInAt"`
	CreatedAt    string             `json:"createdAt"`
}

// ListUsers has what only an admin may see about an account.
func (h *FamilyHandler) ListUsers(w http.ResponseWriter, r *http.Request) {
	connections, err := h.registry.Connections(h.db, "")
	if err != nil {
		logs.Errorf("list users: %v", err)
		writeError(w, http.StatusInternalServerError, "could not load the users")
		return
	}
	rows, err := h.db.QueryContext(r.Context(), `SELECT id, name, role, COALESCE(username, ''), email, color, COALESCE(avatar_url, ''), disabled,
			COALESCE(password_hash, '') != '', last_sign_in_at, created_at
		FROM family_members WHERE role != 'kiosk' AND family_id = ? ORDER BY sort_order, name`, auth.UserFromContext(r.Context()).FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load the users")
		return
	}
	defer rows.Close()
	users := []adminUser{}
	for rows.Next() {
		var u adminUser
		if err := rows.Scan(&u.ID, &u.Name, &u.Role, &u.Username, &u.Email, &u.Color, &u.AvatarURL, &u.Disabled,
			&u.HasPassword, &u.LastSignInAt, &u.CreatedAt); err != nil {
			logs.Errorf("list users: %v", err)
			writeError(w, http.StatusInternalServerError, "could not load the users")
			return
		}
		u.Connections = append([]oauth.Connection{}, connections[u.ID]...)
		users = append(users, u)
	}
	writeJSON(w, http.StatusOK, users)
}

func listLogs(w http.ResponseWriter, r *http.Request) {
	level := slog.LevelInfo
	if wanted := r.URL.Query().Get("level"); wanted != "" {
		if err := level.UnmarshalText([]byte(wanted)); err != nil {
			writeError(w, http.StatusBadRequest, "there is no such log level")
			return
		}
	}
	writeJSON(w, http.StatusOK, logs.Recent(level))
}

// SignIn says how people can sign in now, and which address a provider must allow.
func (h *OAuthAdminHandler) SignIn(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"callbackUrl": publicOrigin(r) + "/api/auth/oauth/callback",
		"active":      h.registry.PublicList(),
		// The one set with OAUTH_* on the server, which has nothing to edit.
		"fromServer": h.registry.FromServer(),
		// When off, the sign-in page offers single sign-on first. A password still works.
		"passwordFirst": h.registry.AllowLocalLogin() || !h.registry.Enabled(),
	})
}

// Test tries the saved settings of a provider.
func (h *OAuthAdminHandler) Test(w http.ResponseWriter, r *http.Request) {
	row, err := h.getProvider(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}
	if row.ClientSecret == "" {
		writeJSON(w, http.StatusOK, secretUnreadable)
		return
	}
	checkProvider(w, r, row.ProviderType, row.IssuerURL, row.ClientID, row.ClientSecret)
}

var secretUnreadable = oauth.CheckResult{Works: new(bool), Reason: "The saved client secret can’t be read any more. Enter it again."}

// TestUnsaved does the same for settings that were only typed so far. The saved secret
// stands in for a blank one, but only for the address and client ID that it was saved
// for, so it never goes to another server.
func (h *OAuthAdminHandler) TestUnsaved(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ID           string `json:"id"`
		ProviderType string `json:"providerType"`
		IssuerURL    string `json:"issuerUrl"`
		ClientID     string `json:"clientId"`
		ClientSecret string `json:"clientSecret"`
	}
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	address, clientID := strings.TrimSpace(req.IssuerURL), strings.TrimSpace(req.ClientID)
	if parsed, err := url.Parse(address); err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		writeError(w, http.StatusBadRequest, "the issuer address must start with http:// or https://")
		return
	}
	if req.ID != "" && req.ClientSecret == "" {
		saved, err := h.getProvider(req.ID)
		if err != nil {
			writeError(w, http.StatusNotFound, "OAuth provider not found")
			return
		}
		if oauth.SameIssuer(address) == oauth.SameIssuer(saved.IssuerURL) && clientID == saved.ClientID {
			if saved.ClientSecret == "" {
				writeJSON(w, http.StatusOK, secretUnreadable)
				return
			}
			req.ClientSecret = saved.ClientSecret
		}
	}
	checkProvider(w, r, req.ProviderType, address, clientID, req.ClientSecret)
}

func checkProvider(w http.ResponseWriter, r *http.Request, providerType, address, clientID, secret string) {
	provider := oauth.NewProvider(oauth.ProviderConfig{ProviderType: providerType, IssuerURL: address, ClientID: clientID, ClientSecret: secret})
	writeJSON(w, http.StatusOK, provider.Check(r.Context(), publicOrigin(r)+"/api/auth/oauth/callback"))
}

// DisconnectSingleSignOn takes one provider off someone else's account and signs them
// out. Their rights stay the same, and so do the invites and wall screen codes that
// they made. A wall screen has an account of its own and stays signed in.
func (h *FamilyHandler) DisconnectSingleSignOn(w http.ResponseWriter, r *http.Request) {
	id, admin := chi.URLParam(r, "id"), auth.UserFromContext(r.Context())
	if id == admin.MemberID {
		writeError(w, http.StatusBadRequest, "disconnect your own in Settings > Account, which asks for your password")
		return
	}
	var req struct {
		Provider string `json:"provider"`
	}
	if readJSON(r, &req) != nil || req.Provider == "" {
		writeError(w, http.StatusBadRequest, "say which provider to disconnect")
		return
	}
	failed := func(err error) {
		logs.Errorf("disconnect single sign-on: %v", err)
		writeError(w, http.StatusInternalServerError, "could not disconnect it")
	}
	tx, err := h.db.Begin()
	if err != nil {
		failed(err)
		return
	}
	defer tx.Rollback()
	var name string
	var hasPassword bool
	err = tx.QueryRow(`SELECT name, COALESCE(password_hash, '') != ''
		FROM family_members WHERE id = ? AND family_id = ? AND role != 'kiosk'`, id, admin.FamilyID).Scan(&name, &hasPassword)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		writeError(w, http.StatusNotFound, "family member not found")
		return
	case err != nil:
		failed(err)
		return
	case !hasPassword:
		writeError(w, http.StatusConflict, "Set a password first, or they can’t get in.")
		return
	}
	if connected, err := oauth.Disconnect(tx, id, req.Provider); err != nil {
		failed(err)
		return
	} else if !connected {
		writeError(w, http.StatusConflict, "they are not connected to it")
		return
	}
	if err := auth.EndConnecting(tx, id); err != nil {
		failed(err)
		return
	}
	// None is kept: whoever asks is someone else.
	if err := auth.DeleteOtherMemberSessions(tx, id, ""); err != nil {
		failed(err)
		return
	}
	if err := tx.Commit(); err != nil {
		failed(err)
		return
	}
	logs.Infof("%s disconnected the single sign-on of %s", admin.Name, name)
	h.hub.Broadcast("family_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
