package api

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type InviteHandler struct {
	db      *db.DB
	cfg     *config.Config
	vikunja *service.VikunjaService
	logins  *signInLimiter
}

func NewInviteHandler(database *db.DB, cfg *config.Config, vikunja *service.VikunjaService, logins *signInLimiter) *InviteHandler {
	return &InviteHandler{db: database, cfg: cfg, vikunja: vikunja, logins: logins}
}

func (h *InviteHandler) Create(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "not authenticated")
		return
	}

	var req struct {
		Role string `json:"role"`
		// CurrentPassword is that of whoever sends it, for an invite that makes an admin.
		CurrentPassword string `json:"currentPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if req.Role != "admin" && req.Role != "parent" && req.Role != "kid" {
		writeError(w, http.StatusBadRequest, "role must be admin, parent, or kid")
		return
	}
	if req.Role == "admin" && user.Role != "admin" {
		writeError(w, http.StatusForbidden, "only an admin can invite an admin")
		return
	}
	if req.Role == "admin" && !confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}

	tokenBytes := make([]byte, 32)
	rand.Read(tokenBytes)
	token := hex.EncodeToString(tokenBytes)

	id := uuid.New().String()
	expiresAt := time.Now().Add(7 * 24 * time.Hour)

	_, err := h.db.Exec(
		`INSERT INTO invite_links (id, token, family_id, role, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, storedInvite(token, req.Role), user.FamilyID, req.Role, user.MemberID, expiresAt,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"id":        id,
		"token":     token,
		"role":      req.Role,
		"expiresAt": expiresAt.Format(time.RFC3339),
	})
}

// storedInvite is what the database keeps of a token. One that makes an admin cannot be
// read again, not even from the database.
func storedInvite(token, role string) string {
	if role == "admin" {
		return db.HashInvite(token)
	}
	return token
}

func (h *InviteHandler) List(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "not authenticated")
		return
	}

	rows, err := h.db.Query(
		`SELECT i.id, CASE i.role WHEN 'admin' THEN '' ELSE i.token END, i.role, i.expires_at, i.created_at, m.name as created_by_name
		FROM invite_links i
		JOIN family_members m ON m.id = i.created_by
		WHERE i.family_id = ? AND i.used_at IS NULL AND i.expires_at > ? AND (i.role != 'admin' OR ? = 'admin')
		ORDER BY i.created_at DESC`,
		user.FamilyID, time.Now(), user.Role,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer rows.Close()

	type invite struct {
		ID            string `json:"id"`
		Token         string `json:"token,omitempty"` // Not for an admin: that link is shown once.
		Role          string `json:"role"`
		ExpiresAt     string `json:"expiresAt"`
		CreatedAt     string `json:"createdAt"`
		CreatedByName string `json:"createdByName"`
	}

	invites := []invite{}
	for rows.Next() {
		var i invite
		if rows.Scan(&i.ID, &i.Token, &i.Role, &i.ExpiresAt, &i.CreatedAt, &i.CreatedByName) == nil {
			invites = append(invites, i)
		}
	}
	writeJSON(w, http.StatusOK, invites)
}

func (h *InviteHandler) Revoke(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "not authenticated")
		return
	}

	id := chi.URLParam(r, "id")
	_, err := h.db.Exec(
		`DELETE FROM invite_links WHERE id = ? AND family_id = ? AND used_at IS NULL AND (role != 'admin' OR ? = 'admin')`,
		id, user.FamilyID, user.Role,
	)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *InviteHandler) Accept(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token    string `json:"token"`
		Name     string `json:"name"`
		Username string `json:"username"`
		Password string `json:"password"`
		Color    string `json:"color"`
	}
	if err := readSmallJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if err := firstError(cleanTitle(&req.Name, "your name"), checkUsername(&req.Username), checkColor(&req.Color)); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Color == "" {
		req.Color = "#89b4fa"
	}

	var inviteID, role, familyID, inviter, inviterRole string
	var expiresAt time.Time
	err := h.db.QueryRow(
		`SELECT i.id, i.role, i.family_id, i.expires_at, m.id, m.role FROM invite_links i JOIN family_members m ON m.id = i.created_by
			WHERE i.token = CASE i.role WHEN 'admin' THEN ? ELSE ? END AND i.used_at IS NULL`,
		db.HashInvite(req.Token), req.Token,
	).Scan(&inviteID, &role, &familyID, &expiresAt, &inviter, &inviterRole)
	// Whoever sent it must still be allowed to.
	if err != nil || !auth.MemberMay(h.db, inviter, inviterRole, "invites.manage") {
		writeError(w, http.StatusNotFound, "invite not found or already used")
		return
	}
	if time.Now().After(expiresAt) {
		writeError(w, http.StatusGone, "invite has expired")
		return
	}

	if usernameTaken(h.db, req.Username, "") {
		writeError(w, http.StatusConflict, "username already in use")
		return
	}

	if err := auth.CheckNewPassword(req.Password, role); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	passwordHash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeHashError(w, err)
		return
	}

	memberID := uuid.New().String()

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer tx.Rollback()

	// Claiming the invite first means two people cannot use it at once. Whoever sent
	// it may have been turned off or demoted a moment ago.
	claimed, err := tx.Exec(`UPDATE invite_links SET used_at = ? WHERE id = ? AND used_by IS NULL AND used_at IS NULL
		AND EXISTS (SELECT 1 FROM family_members m WHERE m.id = invite_links.created_by AND NOT m.disabled
			AND (m.role = 'admin' OR invite_links.role != 'admin'))`, time.Now(), inviteID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not accept the invite")
		return
	}
	if n, _ := claimed.RowsAffected(); n == 0 {
		writeError(w, http.StatusNotFound, "invite not found or already used")
		return
	}
	if _, err := tx.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		memberID, req.Name, role, req.Color, familyID, req.Username, passwordHash); err != nil {
		if db.IsDuplicate(err) {
			writeError(w, http.StatusConflict, "username already in use")
			return
		}
		writeError(w, http.StatusInternalServerError, "could not create the account")
		return
	}

	if role == "kid" {
		if _, err := tx.Exec(`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES (?, ?, 0)`,
			uuid.New().String(), memberID); err != nil {
			writeError(w, http.StatusInternalServerError, "could not create the cash account")
			return
		}
	}

	if _, err := tx.Exec(`UPDATE invite_links SET used_by = ? WHERE id = ?`, memberID, inviteID); err != nil {
		writeError(w, http.StatusInternalServerError, "could not accept the invite")
		return
	}

	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	ensureTaskList(r.Context(), h.db, h.vikunja, memberID, req.Name, role)

	token, err := auth.CreateSession(h.db, h.cfg.SessionSecret, memberID, "user")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	auth.SetSessionCookie(w, r, token, "")
	logs.Infof("%s joined with an invite from %s", req.Username, clientIP(r, h.cfg.TrustedProxies))

	writeJSON(w, http.StatusOK, map[string]any{
		"memberId": memberID,
		"name":     req.Name,
		"role":     role,
		"familyId": familyID,
		"color":    req.Color,
		"username": req.Username,
	})
}
