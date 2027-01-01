package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync/atomic"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type FamilyHandler struct {
	db             *db.DB
	hub            *Hub
	cash           *service.CashService
	vikunja        *service.VikunjaService
	choreTemplates *service.ChoreTemplateService
	logins         *signInLimiter
	registry       *oauth.Registry
}

type FamilyMember struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Role             string `json:"role"`
	AvatarURL        string `json:"avatarUrl"`
	Color            string `json:"color"`
	SortOrder        int    `json:"sortOrder"`
	Birthday         string `json:"birthday"`
	VikunjaProjectID int64  `json:"vikunjaProjectId"`
	CanLogin         bool   `json:"canLogin"`
	Username         string `json:"username,omitempty"`
	CreatedAt        string `json:"createdAt"`
	CashEnabled      bool   `json:"cashEnabled"`
	ChoresEnabled    bool   `json:"choresEnabled"`
	// These are only for people who manage the family. SingleSignOn says that they are
	// connected to a provider, which may be off.
	Email        *string `json:"email,omitempty"`
	Disabled     *bool   `json:"disabled,omitempty"`
	SingleSignOn *bool   `json:"singleSignOn,omitempty"`
}

const familyMemberColumns = `id, name, role, avatar_url, color, sort_order, COALESCE(birthday, ''), COALESCE(vikunja_project_id, 0), CASE WHEN COALESCE(password_hash, '') != '' THEN 1 ELSE 0 END, COALESCE(username, ''), created_at, cash_enabled, chores_enabled, email, disabled`

// fields matches familyMemberColumns.
func (m *FamilyMember) fields() []any {
	return []any{&m.ID, &m.Name, &m.Role, &m.AvatarURL, &m.Color, &m.SortOrder, &m.Birthday, &m.VikunjaProjectID, &m.CanLogin, &m.Username, &m.CreatedAt, &m.CashEnabled, &m.ChoresEnabled, &m.Email, &m.Disabled}
}

// shownTo leaves out what only someone who manages the family may see.
func (m *FamilyMember) shownTo(user *auth.UserInfo) {
	if user == nil || !auth.HasPermission(user, "family.manage") {
		m.Email, m.Disabled, m.SingleSignOn = nil, nil, nil
	}
}

type CreateFamilyMemberRequest struct {
	Name     string `json:"name"`
	Role     string `json:"role"`
	Color    string `json:"color"`
	Username string `json:"username,omitempty"`
	Password string `json:"password,omitempty"`
	// CurrentPassword is that of whoever adds an admin.
	CurrentPassword string `json:"currentPassword"`
}

func (h *FamilyHandler) List(w http.ResponseWriter, r *http.Request) {
	if h.vikunja != nil {
		go ensureTaskLists(context.WithoutCancel(r.Context()), h.db, h.vikunja, h.choreTemplates)
	}

	connections, err := h.registry.Connections(h.db, "")
	if err != nil {
		logs.Warnf("list single sign-on connections: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to list family members")
		return
	}
	query := `SELECT ` + familyMemberColumns + ` FROM family_members WHERE role != 'kiosk'`
	args := []any{}
	if user := auth.UserFromContext(r.Context()); user != nil && user.FamilyID != "" {
		query += ` AND family_id = ?`
		args = append(args, user.FamilyID)
	}
	query += ` ORDER BY sort_order, name`
	rows, err := h.db.Query(query, args...)
	if err != nil {
		logs.Warnf("list family members: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to list family members")
		return
	}
	defer rows.Close()

	members := []FamilyMember{}
	for rows.Next() {
		var m FamilyMember
		if err := rows.Scan(m.fields()...); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to scan family member")
			return
		}
		m.SingleSignOn = new(len(connections[m.ID]) > 0)
		m.shownTo(auth.UserFromContext(r.Context()))
		members = append(members, m)
	}

	writeJSON(w, http.StatusOK, members)
}

func (h *FamilyHandler) Get(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var m FamilyMember
	query := `SELECT ` + familyMemberColumns + ` FROM family_members WHERE id = ?`
	args := []any{id}
	if user := auth.UserFromContext(r.Context()); user != nil && user.FamilyID != "" {
		query += ` AND family_id = ?`
		args = append(args, user.FamilyID)
	}
	err := h.db.QueryRow(query, args...).
		Scan(m.fields()...)
	if err != nil {
		writeError(w, http.StatusNotFound, "family member not found")
		return
	}
	connections, err := h.registry.Connections(h.db, id)
	if err != nil {
		logs.Warnf("read single sign-on connections: %v", err)
		writeError(w, http.StatusInternalServerError, "failed to load the family member")
		return
	}
	m.SingleSignOn = new(len(connections[id]) > 0)
	m.shownTo(auth.UserFromContext(r.Context()))
	writeJSON(w, http.StatusOK, m)
}

func (h *FamilyHandler) UpdateParticipation(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var request struct {
		CashEnabled   *bool `json:"cashEnabled"`
		ChoresEnabled *bool `json:"choresEnabled"`
	}
	if err := readJSON(r, &request); err != nil || (request.CashEnabled == nil && request.ChoresEnabled == nil) {
		writeError(w, http.StatusBadRequest, "choose Cash or Chores participation")
		return
	}
	result, err := h.db.ExecContext(r.Context(), `UPDATE family_members
		SET cash_enabled = COALESCE(?, cash_enabled), chores_enabled = COALESCE(?, chores_enabled)
		WHERE id = ? AND family_id = ? AND role = 'kid'`,
		request.CashEnabled, request.ChoresEnabled, chi.URLParam(r, "id"), user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not update participation")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "kid not found")
		return
	}
	h.hub.Broadcast("participation_updated", map[string]string{"familyId": user.FamilyID})
	if request.CashEnabled != nil {
		if accounts, err := h.cash.ListAccounts(); err == nil {
			if accounts == nil {
				accounts = []service.AccountWithMember{}
			}
			h.hub.Broadcast("cash_accounts", accounts)
		}
	}
	h.Get(w, r)
}

// familyProject is the Vikunja project that everyone's own list sits under.
func familyProject(ctx context.Context, database *db.DB, vikunja *service.VikunjaService) (int64, error) {
	var raw string
	err := database.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = 'vikunja_family_project_id'`).Scan(&raw)
	if err == nil && raw != "" {
		var id int64
		if json.Unmarshal([]byte(raw), &id) == nil && id > 0 {
			return id, nil
		}
	}

	projectID, err := vikunja.CreateProject(ctx, "Family", 0)
	if err != nil {
		return 0, err
	}
	encoded, _ := json.Marshal(projectID)
	_, err = database.ExecContext(ctx, `INSERT INTO app_settings (key, value) VALUES ('vikunja_family_project_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(encoded))
	return projectID, err
}

// ensureTaskList gives a person somewhere to keep chores and tasks: a project in
// Vikunja when it is connected, otherwise a list in this app. A list kept here
// moves over once Vikunja is connected.
func ensureTaskList(ctx context.Context, database *db.DB, vikunja *service.VikunjaService, memberID, name, role string) {
	if vikunja == nil || role == "kiosk" || memberID == "" || name == "" {
		return
	}

	var listID int64
	if err := database.QueryRowContext(ctx, `SELECT COALESCE(vikunja_project_id, 0) FROM family_members WHERE id = ?`, memberID).Scan(&listID); err != nil {
		return
	}
	connected := vikunja.Configured()
	if listID > 0 && !(connected && vikunja.KeptHere(listID)) {
		return
	}

	var parentID int64
	if connected {
		var err error
		if parentID, err = familyProject(ctx, database, vikunja); err != nil {
			logs.Warnf("could not create the family project in Vikunja: %v", err)
			return
		}
	}
	if listID > 0 {
		if err := vikunja.MoveToVikunja(ctx, memberID, name, listID, parentID); err != nil {
			logs.Warnf("could not move a task list to Vikunja: %v", err)
		}
		return
	}
	listID, err := vikunja.CreateProject(ctx, name, parentID)
	if err != nil {
		logs.Warnf("could not create a task list for %s: %v", memberID, err)
		return
	}
	if _, err := database.ExecContext(ctx, `UPDATE family_members SET vikunja_project_id = ? WHERE id = ?`, listID, memberID); err != nil {
		logs.Warnf("could not save the task list for %s: %v", memberID, err)
	}
}

var taskListsRunning atomic.Bool

// ensureTaskLists covers people who were added while Vikunja was unreachable or
// before it was connected.
func ensureTaskLists(ctx context.Context, database *db.DB, vikunja *service.VikunjaService, chores *service.ChoreTemplateService) {
	if vikunja == nil || !taskListsRunning.CompareAndSwap(false, true) {
		return
	}
	defer taskListsRunning.Store(false)

	rows, err := database.QueryContext(ctx, `SELECT id, name, role, COALESCE(vikunja_project_id, 0) FROM family_members WHERE role != 'kiosk'`)
	if err != nil {
		return
	}
	type member struct{ id, name, role string }
	var waiting []member
	for rows.Next() {
		var m member
		var listID int64
		if rows.Scan(&m.id, &m.name, &m.role, &listID) == nil && (listID == 0 || vikunja.KeptHere(listID)) {
			waiting = append(waiting, m)
		}
	}
	rows.Close()
	if len(waiting) == 0 {
		return
	}
	if chores != nil && vikunja.Configured() {
		// A check-off during the move would land on the old copy.
		defer chores.LockTaskChanges()()
	}
	for _, m := range waiting {
		ensureTaskList(ctx, database, vikunja, m.id, m.name, m.role)
	}
}

func (h *FamilyHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req CreateFamilyMemberRequest
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := cleanTitle(&req.Name, "a name"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := checkColor(&req.Color); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Role == "" || req.Color == "" {
		writeError(w, http.StatusBadRequest, "role and color are required")
		return
	}

	if req.Role != "admin" && req.Role != "parent" && req.Role != "kid" {
		writeError(w, http.StatusBadRequest, "role must be 'admin', 'parent', or 'kid'")
		return
	}

	if req.Role == "admin" && !isAdmin(r) {
		writeError(w, http.StatusForbidden, "only an admin can add an admin")
		return
	}

	req.Username = strings.TrimSpace(req.Username)
	if (req.Role != "kid" || req.Username != "" || req.Password != "") && (req.Username == "" || req.Password == "") {
		writeError(w, http.StatusBadRequest, "a username and password are both needed to sign in")
		return
	}
	if req.Username != "" {
		if err := checkUsername(&req.Username); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if usernameTaken(h.db, req.Username, "") {
		writeError(w, http.StatusConflict, "username already in use")
		return
	}

	if req.Role == "admin" && !confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}

	id := uuid.New().String()
	var passwordHash string
	if req.Password != "" {
		err := auth.CheckNewPassword(req.Password, req.Role)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		passwordHash, err = auth.HashPassword(req.Password)
		if err != nil {
			writeHashError(w, err)
			return
		}
	}

	familyID := ""
	if user := auth.UserFromContext(r.Context()); user != nil {
		familyID = user.FamilyID
	} else {
		h.db.QueryRow(`SELECT id FROM families LIMIT 1`).Scan(&familyID)
	}

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start transaction")
		return
	}
	defer tx.Rollback()

	_, err = tx.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		id, req.Name, req.Role, req.Color, familyID, req.Username, passwordHash)
	if db.IsDuplicate(err) {
		writeError(w, http.StatusConflict, "username already in use")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create family member")
		return
	}

	if req.Role == "kid" {
		accountID := uuid.New().String()
		_, err = tx.Exec(`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES (?, ?, 0)`, accountID, id)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to create the cash account")
			return
		}
	}

	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to commit")
		return
	}

	ensureTaskList(r.Context(), h.db, h.vikunja, id, req.Name, req.Role)

	h.hub.Broadcast("family_updated", nil)
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (h *FamilyHandler) Update(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")

	var req struct {
		Name      *string `json:"name"`
		Color     *string `json:"color"`
		AvatarURL *string `json:"avatarUrl"`
		SortOrder *int    `json:"sortOrder"`
		Birthday  *string `json:"birthday"`
		Username  *string `json:"username"`
		Password  *string `json:"password"`
		Role      *string `json:"role"`
		Email     *string `json:"email"`
		Disabled  *bool   `json:"disabled"`
		// CurrentPassword is that of whoever asks. It is needed to change how you sign in
		// yourself, to set someone else's password and to make someone an admin.
		CurrentPassword string `json:"currentPassword"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := checkColor(req.Color); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	user := auth.UserFromContext(r.Context())
	var role, username, passwordHash, email string
	err := h.db.QueryRow(`SELECT role, COALESCE(username, ''), COALESCE(password_hash, ''), email FROM family_members WHERE id = ? AND family_id = ?`, id, user.FamilyID).
		Scan(&role, &username, &passwordHash, &email)
	if err != nil {
		writeError(w, http.StatusNotFound, "family member not found")
		return
	}
	if role == "admin" && user.Role != "admin" {
		writeError(w, http.StatusForbidden, "only an admin can change an admin")
		return
	}

	if req.Name != nil {
		if err := cleanTitle(req.Name, "a name"); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if req.AvatarURL != nil {
		if err := checkPicture(*req.AvatarURL); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if req.Birthday != nil {
		if err := checkPastDate(*req.Birthday, "the birthday", time.UTC); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if req.Email != nil {
		if err := checkEmail(req.Email); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if req.Disabled != nil {
		switch {
		case user.Role != "admin":
			writeError(w, http.StatusForbidden, "only an admin can turn an account off or on")
			return
		case role == "kiosk":
			writeError(w, http.StatusBadRequest, "sign this wall screen out in Settings instead")
			return
		case *req.Disabled && user.MemberID == id:
			writeError(w, http.StatusBadRequest, "ask another admin to turn off your own account")
			return
		}
	}
	newRole := role
	if req.Role != nil && *req.Role != role {
		adults := map[string]bool{"admin": true, "parent": true}
		switch newRole = *req.Role; {
		case user.Role != "admin":
			writeError(w, http.StatusForbidden, "only an admin can change what someone may do")
			return
		case !adults[role] || !adults[newRole]:
			writeError(w, http.StatusBadRequest, "only a parent can become an admin, and an admin a parent")
			return
		case user.MemberID == id:
			writeError(w, http.StatusBadRequest, "ask another admin to change your own role")
			return
		}
	}
	if req.Password != nil && *req.Password == "" {
		req.Password = nil
	}
	if req.Username != nil {
		*req.Username = strings.TrimSpace(*req.Username)
	}
	ownSignIn := user.MemberID == id && ((req.Username != nil && *req.Username != username) || (req.Email != nil && *req.Email != email))
	if (ownSignIn || req.Password != nil || (newRole == "admin" && role != "admin")) &&
		!confirmsThemselves(w, r, h.db, h.logins, req.CurrentPassword) {
		return
	}
	if req.Username != nil && *req.Username != username && *req.Username != "" {
		if err := checkUsername(req.Username); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		if passwordHash == "" && req.Password == nil {
			connections, err := h.registry.Connections(h.db, id)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "could not save changes")
				return
			}
			if len(connections[id]) == 0 {
				writeError(w, http.StatusBadRequest, "a username and password are both needed to sign in")
				return
			}
		}
	}
	if req.Username != nil {
		username = *req.Username
		if usernameTaken(h.db, username, id) {
			writeError(w, http.StatusConflict, "username already in use")
			return
		}
	}
	if username == "" && (req.Password != nil || (req.Username != nil && passwordHash != "")) {
		writeError(w, http.StatusBadRequest, "a username is needed to sign in")
		return
	}
	var newHash *string
	if req.Password != nil {
		if err := auth.CheckNewPassword(*req.Password, role); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		hash, err := auth.HashPassword(*req.Password)
		if err != nil {
			writeHashError(w, err)
			return
		}
		newHash = &hash
	}

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save changes")
		return
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE family_members SET name = COALESCE(?, name), color = COALESCE(?, color),
		avatar_url = COALESCE(?, avatar_url), sort_order = COALESCE(?, sort_order), birthday = COALESCE(?, birthday),
		username = COALESCE(?, username), password_hash = COALESCE(?, password_hash),
		email = COALESCE(?, email), disabled = COALESCE(?, disabled), role = ? WHERE id = ?`,
		req.Name, req.Color, req.AvatarURL, req.SortOrder, req.Birthday, req.Username, newHash, req.Email, req.Disabled, newRole, id); err != nil {
		if db.IsDuplicate(err) {
			writeError(w, http.StatusConflict, "username already in use")
			return
		}
		logs.Warnf("update family member: %v", err)
		writeError(w, http.StatusInternalServerError, "could not save changes")
		return
	}
	turnedOff := req.Disabled != nil && *req.Disabled
	if role == "admin" && (newRole != "admin" || turnedOff) {
		if err := keepsAnAdmin(tx); err != nil {
			writeError(w, http.StatusConflict, err.Error())
			return
		}
	}
	if newHash != nil || req.Disabled != nil || newRole != role {
		if err := auth.EndUnfinished(tx, id); err != nil {
			writeError(w, http.StatusInternalServerError, "could not save changes")
			return
		}
	}
	// A new password signs out every other device, such as a lost phone.
	if newHash != nil || turnedOff || newRole != role {
		if err := auth.DeleteOtherMemberSessions(tx, id, user.SessionID); err != nil {
			writeError(w, http.StatusInternalServerError, "could not save changes")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "could not save changes")
		return
	}

	if newHash != nil && user.MemberID == id && username != "" {
		h.logins.remember(w, r, strings.ToLower(username))
	}

	var memberName string
	h.db.QueryRow(`SELECT name FROM family_members WHERE id = ?`, id).Scan(&memberName)

	if h.vikunja != nil && role != "kiosk" {
		var vikunjaProjectID int64
		h.db.QueryRow(`SELECT COALESCE(vikunja_project_id, 0) FROM family_members WHERE id = ?`, id).Scan(&vikunjaProjectID)

		if vikunjaProjectID == 0 {
			ensureTaskList(r.Context(), h.db, h.vikunja, id, memberName, role)
		} else if req.Name != nil {
			if err := h.vikunja.UpdateProject(r.Context(), vikunjaProjectID, *req.Name); err != nil {
				logs.Warnf("failed to rename Vikunja project %d: %v", vikunjaProjectID, err)
			}
		}
	}

	h.hub.Broadcast("family_updated", nil)
	if newRole != role {
		h.hub.Broadcast("permissions_updated", map[string]string{"memberId": id})
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

func (h *FamilyHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")

	if user := auth.UserFromContext(r.Context()); user != nil && user.MemberID == id {
		writeError(w, http.StatusBadRequest, "you cannot remove your own account")
		return
	}

	var role string
	err := h.db.QueryRow(`SELECT role FROM family_members WHERE id = ? AND family_id = ?`, id, auth.UserFromContext(r.Context()).FamilyID).Scan(&role)
	if err != nil {
		writeError(w, http.StatusNotFound, "family member not found")
		return
	}

	if role == "admin" && !isAdmin(r) {
		writeError(w, http.StatusForbidden, "only an admin can remove an admin")
		return
	}
	if err := h.remove(r.Context(), id, auth.UserFromContext(r.Context()).MemberID); errors.Is(err, errLastAdmin) {
		writeError(w, http.StatusConflict, err.Error())
		return
	} else if err != nil {
		logs.Warnf("delete family member %s: %v", id, err)
		writeError(w, http.StatusInternalServerError, "failed to remove family member")
		return
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// remove takes a person out of the family. What they made for everyone passes to heirID.
func (h *FamilyHandler) remove(ctx context.Context, id, heirID string) error {
	var vikunjaProjectID int64
	if err := h.db.QueryRow(`SELECT COALESCE(vikunja_project_id, 0) FROM family_members WHERE id = ?`, id).Scan(&vikunjaProjectID); err != nil {
		return err
	}
	if err := deleteFamilyMember(ctx, h.db, id, heirID); err != nil {
		return err
	}
	if h.vikunja != nil && vikunjaProjectID > 0 {
		if err := h.vikunja.DeleteProject(ctx, vikunjaProjectID); err != nil {
			logs.Warnf("failed to delete Vikunja project %d for member %s: %v", vikunjaProjectID, id, err)
		}
	}

	if h.choreTemplates != nil {
		if err := h.choreTemplates.RemoveMemberFromTemplates(id); err != nil {
			logs.Warnf("failed to clean up chore templates for member %s: %v", id, err)
		}
	}
	h.hub.Broadcast("family_updated", nil)
	return nil
}

var errLastAdmin = errors.New("the family needs at least one admin")

// keepsAnAdmin is asked inside the change itself, since two admins may remove
// each other at the same moment.
func keepsAnAdmin(tx *sql.Tx) error {
	var admins int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM family_members WHERE role = 'admin' AND NOT disabled`).Scan(&admins); err != nil {
		return err
	}
	if admins == 0 {
		return errLastAdmin
	}
	return nil
}

// deleteFamilyMember removes a person while keeping what they left for others.
// Cash they awarded stays in the kid's history, and countdowns and timers pass to
// the adult doing the removal. Notes are private, so they go with the person.
func deleteFamilyMember(ctx context.Context, database *db.DB, id, heirID string) error {
	tx, err := database.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := auth.EndUnfinished(tx, id); err != nil {
		return err
	}
	for _, statement := range []string{
		`UPDATE sanders_cash_transactions SET awarded_by = NULL WHERE awarded_by = ?1`,
		`UPDATE redemptions SET resolved_by = NULL WHERE resolved_by = ?1`,
		`DELETE FROM redemptions WHERE member_id = ?1`,
		`UPDATE invite_links SET used_by = NULL WHERE used_by = ?1`,
		`UPDATE invite_links SET created_by = ?2 WHERE created_by = ?1`,
		`UPDATE family_notes SET created_by = ?2 WHERE created_by = ?1 AND shared`,
		`DELETE FROM family_notes WHERE created_by = ?1`,
		`UPDATE family_countdowns SET created_by = ?2 WHERE created_by = ?1`,
		`UPDATE family_timers SET created_by = ?2 WHERE created_by = ?1`,
		`DELETE FROM family_members WHERE id = ?1`,
	} {
		if _, err := tx.ExecContext(ctx, statement, id, heirID); err != nil {
			return err
		}
	}
	if err := keepsAnAdmin(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// usernameTaken ignores case, as signing in does.
func usernameTaken(database *db.DB, username, excludeID string) bool {
	if username == "" {
		return false
	}
	var taken bool
	err := database.QueryRow(`SELECT EXISTS(SELECT 1 FROM family_members WHERE LOWER(username) = LOWER(?) AND id != ?)`, username, excludeID).Scan(&taken)
	return err != nil || taken
}

func isAdmin(r *http.Request) bool {
	user := auth.UserFromContext(r.Context())
	return user != nil && user.Role == "admin"
}
