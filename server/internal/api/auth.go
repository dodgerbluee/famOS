package api

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/google/uuid"
)

type AuthHandler struct {
	applyTimezone func()
	db            *db.DB
	cfg           *config.Config
	vikunja       *service.VikunjaService
	logins        *signInLimiter
}

// The hash of a random value nobody can type.
var unknownUserHash = func() string {
	hash, _ := auth.HashPassword(uuid.New().String())
	return hash
}()

func (h *AuthHandler) SetupStatus(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{
		"needsSetup": auth.NeedsSetup(h.db),
	})
}

func (h *AuthHandler) Setup(w http.ResponseWriter, r *http.Request) {
	if !auth.NeedsSetup(h.db) {
		writeError(w, http.StatusForbidden, "already initialized")
		return
	}

	var req struct {
		FamilyName string `json:"familyName"`
		Name       string `json:"name"`
		Username   string `json:"username"`
		Password   string `json:"password"`
		Color      string `json:"color"`
		Timezone   string `json:"timezone"`
	}
	if err := readSmallJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if err := firstError(cleanTitle(&req.FamilyName, "a family name"), cleanTitle(&req.Name, "your name"),
		checkUsername(&req.Username), checkColor(&req.Color)); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Color == "" {
		req.Color = "#89b4fa"
	}

	if err := auth.CheckNewPassword(req.Password, "admin"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	passwordHash, err := auth.HashPassword(req.Password)
	if err != nil {
		writeHashError(w, err)
		return
	}

	familyID := uuid.New().String()
	memberID := uuid.New().String()

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	defer tx.Rollback()

	// Checked again here: hashing the password left time for another setup.
	created, err := tx.Exec(`INSERT INTO families (id, name) SELECT ?, ?
		WHERE NOT EXISTS (SELECT 1 FROM family_members WHERE role IN ('admin', 'parent', 'kid'))`, familyID, req.FamilyName)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create the family")
		return
	}
	if count, _ := created.RowsAffected(); count == 0 {
		writeError(w, http.StatusForbidden, "already initialized")
		return
	}
	if _, err := tx.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES (?, ?, 'admin', ?, ?, ?, ?)`,
		memberID, req.Name, req.Color, familyID, req.Username, passwordHash); err != nil {
		writeError(w, http.StatusInternalServerError, "could not create the first account")
		return
	}
	if _, err := tx.Exec(`INSERT INTO calendar_sources (id, name, type, url, color) VALUES (?, 'Family', ?, '', '#7c83ff')`, uuid.New().String(), service.LocalCalendar); err != nil {
		writeError(w, http.StatusInternalServerError, "could not create the family calendar")
		return
	}
	// The browser knows where the family is; a container usually says UTC.
	if req.Timezone != "" && service.CheckDisplaySetting("display_timezone", req.Timezone) == nil {
		if err := service.SaveTimezone(tx, h.cfg.Timezone, req.Timezone); err != nil {
			writeError(w, http.StatusInternalServerError, "could not save the timezone")
			return
		}
	}

	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	ensureTaskList(r.Context(), h.db, h.vikunja, memberID, req.Name, "admin")
	if h.applyTimezone != nil {
		h.applyTimezone()
	}

	token, err := auth.CreateSession(h.db, h.cfg.SessionSecret, memberID, "user")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	auth.SetSessionCookie(w, r, token, "")
	logs.Infof("%s set up the household from %s", req.Username, clientIP(r, h.cfg.TrustedProxies))

	writeJSON(w, http.StatusOK, map[string]any{
		"memberId": memberID,
		"name":     req.Name,
		"role":     "admin",
		"familyId": familyID,
		"color":    req.Color,
		"username": req.Username,
	})
}

func (h *AuthHandler) Login(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := readSmallJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}

	req.Username = strings.TrimSpace(req.Username)
	if utf8.RuneCountInString(req.Username) > longestUsername {
		writeError(w, http.StatusUnauthorized, "invalid credentials")
		return
	}
	if tooBusy(w) {
		return
	}
	account := strings.ToLower(req.Username)
	if !h.logins.take(r, account) {
		writeTooManyTries(w)
		return
	}
	memberID, passwordHash, _, err := auth.FindMemberByUsername(h.db, req.Username)
	if err != nil || passwordHash == "" {
		passwordHash = unknownUserHash // Spend the same time whether or not the name exists.
	}
	right, busy := auth.CheckPassword(passwordHash, req.Password)
	if busy != nil {
		writeBusy(w)
		return
	}
	if !right || err != nil {
		logs.Warnf("sign-in failed from %s", clientIP(r, h.cfg.TrustedProxies))
		writeError(w, http.StatusUnauthorized, "invalid credentials")
		return
	}
	if err := auth.UpdateHash(h.db, memberID, passwordHash, req.Password); err != nil {
		logs.Warnf("could not store a password in the newer format: %v", err)
	}
	h.logins.reset(r, account)
	h.logins.remember(w, r, account)

	token, err := auth.CreateSession(h.db, h.cfg.SessionSecret, memberID, "user")
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	auth.SetSessionCookie(w, r, token, "")
	logs.Infof("%s signed in from %s", account, clientIP(r, h.cfg.TrustedProxies))

	var name, role, familyID, color, username string
	h.db.QueryRow(`SELECT name, role, family_id, color, COALESCE(username, '') FROM family_members WHERE id = ?`, memberID).
		Scan(&name, &role, &familyID, &color, &username)

	writeJSON(w, http.StatusOK, map[string]any{
		"memberId":    memberID,
		"name":        name,
		"role":        role,
		"familyId":    familyID,
		"color":       color,
		"username":    username,
		"permissions": auth.ResolvePermissions(role, nil),
	})
}

func (h *AuthHandler) Logout(w http.ResponseWriter, r *http.Request) {
	cookie, err := r.Cookie("session")
	if err == nil {
		hash := auth.TokenHash(cookie.Value)
		auth.DeleteSession(h.db, hash)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     "session",
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *AuthHandler) Me(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "not authenticated")
		return
	}

	permissions := auth.ResolvePermissions(user.Role, user.Overrides)

	writeJSON(w, http.StatusOK, map[string]any{
		"memberId":    user.MemberID,
		"name":        user.Name,
		"role":        user.Role,
		"familyId":    user.FamilyID,
		"color":       user.Color,
		"username":    user.Username,
		"sessionId":   user.SessionID,
		"sessionType": user.SessionType,
		"permissions": permissions,
	})
}
