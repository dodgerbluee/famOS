package api

import (
	"net/http"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// adjustablePermissions may differ from a person's role. Managing people,
// settings and invites stays tied to the role, so this cannot make an admin.
var adjustablePermissions = []string{
	"calendar.view", "calendar.edit", "cameras.view", "smart.view", "smart.control", "music.view", "music.control",
	"sanders_cash.view", "sanders_cash.award", "rewards.view", "rewards.redeem", "rewards.manage", "rewards.resolve",
	"chores.view", "chores.complete", "chores.manage", "tasks.view", "tasks.complete", "tasks.manage",
	"notes.view", "notes.edit", "countdowns.view", "countdowns.manage",
}

type permissionChoice struct {
	Permission string `json:"permission"`
	Allowed    bool   `json:"allowed"`
	Default    bool   `json:"default"`
}

// memberRole answers the request itself when the person cannot be adjusted.
func (h *FamilyHandler) memberRole(w http.ResponseWriter, r *http.Request) (id, role string, ok bool) {
	user := auth.UserFromContext(r.Context())
	if user == nil || user.Role != "admin" {
		writeError(w, http.StatusForbidden, "only an admin can change what people may do")
		return "", "", false
	}
	id = chi.URLParam(r, "id")
	if err := h.db.QueryRow(`SELECT role FROM family_members WHERE id = ? AND family_id = ?`, id, user.FamilyID).Scan(&role); err != nil {
		writeError(w, http.StatusNotFound, "member not found")
		return "", "", false
	}
	if role == "admin" {
		writeError(w, http.StatusBadRequest, "an admin can always do everything")
		return "", "", false
	}
	return id, role, true
}

func (h *FamilyHandler) GetPermissions(w http.ResponseWriter, r *http.Request) {
	id, role, ok := h.memberRole(w, r)
	if !ok {
		return
	}
	rows, err := h.db.Query(`SELECT permission, allowed FROM permission_overrides WHERE member_id = ?`, id)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load permissions")
		return
	}
	defer rows.Close()
	overrides := map[string]bool{}
	for rows.Next() {
		var permission string
		var allowed bool
		if err := rows.Scan(&permission, &allowed); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to load permissions")
			return
		}
		overrides[permission] = allowed
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load permissions")
		return
	}
	choices := make([]permissionChoice, 0, len(adjustablePermissions))
	for _, permission := range adjustablePermissions {
		choice := permissionChoice{Permission: permission, Default: auth.RoleDefaults[role][permission]}
		choice.Allowed = choice.Default
		if allowed, set := overrides[permission]; set {
			choice.Allowed = allowed
		}
		choices = append(choices, choice)
	}
	writeJSON(w, http.StatusOK, choices)
}

// SetPermission stores a difference from the role, and forgets it when there is none.
func (h *FamilyHandler) SetPermission(w http.ResponseWriter, r *http.Request) {
	id, role, ok := h.memberRole(w, r)
	if !ok {
		return
	}
	var req struct {
		Permission string `json:"permission"`
		Allowed    *bool  `json:"allowed"`
	}
	if err := readJSON(r, &req); err != nil || req.Allowed == nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	known := false
	for _, permission := range adjustablePermissions {
		known = known || permission == req.Permission
	}
	if !known {
		writeError(w, http.StatusBadRequest, "this permission comes with the role")
		return
	}
	var err error
	if *req.Allowed == auth.RoleDefaults[role][req.Permission] {
		_, err = h.db.Exec(`DELETE FROM permission_overrides WHERE member_id = ? AND permission = ?`, id, req.Permission)
	} else {
		_, err = h.db.Exec(`INSERT INTO permission_overrides (id, member_id, permission, allowed) VALUES (?, ?, ?, ?)
			ON CONFLICT(member_id, permission) DO UPDATE SET allowed = excluded.allowed`, uuid.New().String(), id, req.Permission, *req.Allowed)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save permission")
		return
	}
	h.hub.Broadcast("permissions_updated", map[string]string{"memberId": id})
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}
