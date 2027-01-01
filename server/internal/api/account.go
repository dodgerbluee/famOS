package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
)

// AccountHandler is what adults do with their own account. A parent looks after a
// kid's account, and a wall screen has none.
type AccountHandler struct {
	family   *FamilyHandler
	registry *oauth.Registry
	logins   *signInLimiter
}

type accountInfo struct {
	Name        string `json:"name"`
	Username    string `json:"username"`
	Email       string `json:"email"`
	Color       string `json:"color"`
	AvatarURL   string `json:"avatarUrl"`
	HasPassword bool   `json:"hasPassword"`
	// Connections are the ways to sign in that they have besides a password, and
	// NotConnected the providers that they could still connect.
	Connections  []oauth.Connection     `json:"connections"`
	NotConnected []oauth.PublicProvider `json:"notConnected"`
	// SignedInUntil moves on whenever this device is used.
	SignedInUntil time.Time `json:"signedInUntil"`
	OtherDevices  int       `json:"otherDevices"`
}

func (h *AccountHandler) Get(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	info := accountInfo{SignedInUntil: user.SignedInUntil().UTC()}
	err := h.family.db.QueryRowContext(r.Context(), `SELECT name, COALESCE(username, ''), email, color, COALESCE(avatar_url, ''),
			COALESCE(password_hash, '') != '',
			(SELECT COUNT(*) FROM sessions WHERE member_id = m.id AND id != ?)
		FROM family_members m WHERE id = ?`, user.SessionID, user.MemberID).
		Scan(&info.Name, &info.Username, &info.Email, &info.Color, &info.AvatarURL, &info.HasPassword, &info.OtherDevices)
	connections, connectionsErr := h.registry.Connections(h.family.db, user.MemberID)
	if err := errors.Join(err, connectionsErr); err != nil {
		logs.Errorf("read account: %v", err)
		writeError(w, http.StatusInternalServerError, "could not load your account")
		return
	}
	info.Connections = append([]oauth.Connection{}, connections[user.MemberID]...)
	info.NotConnected = h.registry.NotConnected(info.Connections)
	writeJSON(w, http.StatusOK, info)
}

// confirms answers the request itself unless password is the one of whoever is
// signed in. Wrong tries count for the device that they are typed on.
func confirms(w http.ResponseWriter, r *http.Request, logins *signInLimiter, hash, password string) bool {
	if hash == "" {
		// Someone who only uses single sign-on has none to type, and an open session proves nothing.
		advice := "Ask an admin to set one under Admin > Users first."
		if isAdmin(r) {
			advice = "Ask another admin to set one under Admin > Users first, or run reset-password on the server."
		}
		writeError(w, http.StatusConflict, "This account has no password to confirm this with. "+advice)
		return false
	}
	if password == "" {
		writeError(w, http.StatusForbidden, "type your current password to confirm this")
		return false
	}
	if tooBusy(w) {
		return false
	}
	session := auth.UserFromContext(r.Context()).SessionID
	if !logins.takeSignedIn(session) {
		writeTooManyTries(w)
		return false
	}
	right, err := auth.CheckPassword(hash, password)
	if err != nil {
		writeBusy(w)
		return false
	}
	if !right {
		writeError(w, http.StatusForbidden, "that is not your current password")
		return false
	}
	logins.perAddress.reset("session " + session)
	return true
}

// confirmsThemselves is confirms for the person signed in.
func confirmsThemselves(w http.ResponseWriter, r *http.Request, database *db.DB, logins *signInLimiter, password string) bool {
	user := auth.UserFromContext(r.Context())
	var hash string
	if err := database.QueryRow(`SELECT COALESCE(password_hash, '') FROM family_members WHERE id = ?`, user.MemberID).Scan(&hash); err != nil {
		writeError(w, http.StatusInternalServerError, "could not check your password")
		return false
	}
	return confirms(w, r, logins, hash, password)
}

func (h *AccountHandler) SignOutOthers(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if err := auth.DeleteOtherMemberSessions(h.family.db, user.MemberID, user.SessionID); err != nil {
		writeError(w, http.StatusInternalServerError, "could not sign out the other devices")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// Disconnect takes one provider off the account, which then needs a password.
func (h *AccountHandler) Disconnect(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Provider        string `json:"provider"`
		CurrentPassword string `json:"currentPassword"`
	}
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Provider == "" {
		writeError(w, http.StatusBadRequest, "say which provider to disconnect")
		return
	}
	if !confirmsThemselves(w, r, h.family.db, h.logins, req.CurrentPassword) {
		return
	}
	user := auth.UserFromContext(r.Context())
	done, err := oauth.Disconnect(h.family.db, user.MemberID, req.Provider)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not disconnect it")
		return
	}
	if done {
		logs.Infof("%s disconnected a single sign-on of their own", user.Name)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// Export gives a person everything that is theirs. What the family shares, such as
// the calendar, is in the backups instead.
func (h *AccountHandler) Export(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	export := map[string]any{"exportedAt": time.Now().UTC().Format(time.RFC3339)}
	for name, query := range map[string]string{
		"profile":    `SELECT name, username, email, role, color, birthday, avatar_url, created_at, last_sign_in_at FROM family_members WHERE id = ?`,
		"notes":      `SELECT title, content, drawing, pinned, archived, shared, created_at, updated_at FROM family_notes WHERE created_by = ? ORDER BY created_at`,
		"countdowns": `SELECT title, event_date, category, icon, created_at FROM family_countdowns WHERE created_by = ? ORDER BY event_date`,
		"timers":     `SELECT title, icon, ends_at, status, created_at FROM family_timers WHERE created_by = ? ORDER BY created_at`,
	} {
		rows, err := h.family.db.QueryContext(r.Context(), query, user.MemberID)
		if err == nil {
			export[name], err = rowMaps(rows)
		}
		if err != nil {
			logs.Errorf("export %s: %v", name, err)
			writeError(w, http.StatusInternalServerError, "could not make the export")
			return
		}
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", `attachment; filename="horizon-`+time.Now().Format(time.DateOnly)+`.json"`)
	out := json.NewEncoder(w)
	out.SetIndent("", "  ")
	out.Encode(export)
}

func rowMaps(rows *sql.Rows) ([]map[string]any, error) {
	defer rows.Close()
	columns, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	found := []map[string]any{}
	for rows.Next() {
		values, into := make([]any, len(columns)), make([]any, len(columns))
		for i := range values {
			into[i] = &values[i]
		}
		if err := rows.Scan(into...); err != nil {
			return nil, err
		}
		row := map[string]any{}
		for i, column := range columns {
			row[column] = values[i]
		}
		found = append(found, row)
	}
	return found, rows.Err()
}

// Delete removes the account of whoever is signed in. What they made for everyone
// passes to an admin who stays.
func (h *AccountHandler) Delete(w http.ResponseWriter, r *http.Request) {
	var req struct {
		CurrentPassword string `json:"currentPassword"`
	}
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !confirmsThemselves(w, r, h.family.db, h.logins, req.CurrentPassword) {
		return
	}
	user := auth.UserFromContext(r.Context())
	var heir string
	err := h.family.db.QueryRow(`SELECT id FROM family_members WHERE role = 'admin' AND NOT disabled AND id != ? AND family_id = ?
		ORDER BY created_at LIMIT 1`, user.MemberID, user.FamilyID).Scan(&heir)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusConflict, "you are the only admin. Make someone else an admin first")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not delete your account")
		return
	}
	if err := h.family.remove(r.Context(), user.MemberID, heir); errors.Is(err, errLastAdmin) {
		writeError(w, http.StatusConflict, err.Error())
		return
	} else if err != nil {
		logs.Errorf("delete own account: %v", err)
		writeError(w, http.StatusInternalServerError, "could not delete your account")
		return
	}
	http.SetCookie(w, &http.Cookie{Name: "session", Path: "/", HttpOnly: true, MaxAge: -1})
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
