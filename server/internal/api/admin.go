package api

import (
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/logs"
)

type adminUser struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Role         string  `json:"role"`
	Username     string  `json:"username"`
	Email        string  `json:"email"`
	Color        string  `json:"color"`
	AvatarURL    string  `json:"avatarUrl"`
	Disabled     bool    `json:"disabled"`
	HasPassword  bool    `json:"hasPassword"`
	Provider     string  `json:"provider"`
	LastSignInAt *string `json:"lastSignInAt"`
	CreatedAt    string  `json:"createdAt"`
}

// ListUsers has what only an admin may see about an account.
func (h *FamilyHandler) ListUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), `SELECT id, name, role, COALESCE(username, ''), email, color, COALESCE(avatar_url, ''), disabled,
			COALESCE(password_hash, '') != '', COALESCE(oauth_provider, ''), last_sign_in_at, created_at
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
			&u.HasPassword, &u.Provider, &u.LastSignInAt, &u.CreatedAt); err != nil {
			logs.Errorf("list users: %v", err)
			writeError(w, http.StatusInternalServerError, "could not load the users")
			return
		}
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
		// When off, the sign-in page offers single sign-on first. A password still works.
		"passwordFirst": h.registry.AllowLocalLogin() || !h.registry.Enabled(),
	})
}

// Test asks a saved provider how it works, which fails when its address is wrong.
func (h *OAuthAdminHandler) Test(w http.ResponseWriter, r *http.Request) {
	row, err := h.getProvider(chi.URLParam(r, "id"))
	if err != nil {
		writeError(w, http.StatusNotFound, "OAuth provider not found")
		return
	}
	h.testIssuer(w, r, row.IssuerURL)
}

// TestUnsaved does the same for an address that was only typed so far.
func (h *OAuthAdminHandler) TestUnsaved(w http.ResponseWriter, r *http.Request) {
	var req struct {
		IssuerURL string `json:"issuerUrl"`
	}
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	address := strings.TrimSpace(req.IssuerURL)
	if parsed, err := url.Parse(address); err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		writeError(w, http.StatusBadRequest, "the issuer address must start with http:// or https://")
		return
	}
	h.testIssuer(w, r, address)
}

func (h *OAuthAdminHandler) testIssuer(w http.ResponseWriter, r *http.Request, address string) {
	if err := h.registry.Check(r.Context(), address); err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
