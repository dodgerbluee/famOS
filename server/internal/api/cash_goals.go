package api

import (
	"net/http"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5"
)

// canActFor lets kids act for themselves and holders of adultPermission act for anyone.
func canActFor(user *auth.UserInfo, memberID, adultPermission string) bool {
	return user != nil && (auth.HasPermission(user, adultPermission) || (user.Role == "kid" && user.MemberID == memberID))
}

func (h *SandersCashHandler) ListGoals(w http.ResponseWriter, r *http.Request) {
	goals, err := h.svc.ListGoals(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load goals")
		return
	}
	writeJSON(w, http.StatusOK, goals)
}

func (h *SandersCashHandler) CreateGoal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		MemberID string `json:"memberId"`
		Name     string `json:"name"`
		Emoji    string `json:"emoji"`
		Target   int    `json:"target"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	if req.Name == "" || len(req.Name) > 80 || len(req.Emoji) > 32 || req.Target <= 0 || req.Target > 10_000_000 {
		writeError(w, http.StatusBadRequest, "give the goal a name and an amount")
		return
	}
	if !canActFor(auth.UserFromContext(r.Context()), req.MemberID, "sanders_cash.award") {
		writeError(w, http.StatusForbidden, "you can only add goals for yourself")
		return
	}
	if _, err := h.svc.GetAccountByMemberID(req.MemberID); err != nil {
		writeError(w, http.StatusNotFound, "account not found")
		return
	}
	goal, err := h.svc.CreateGoal(r.Context(), req.MemberID, req.Name, req.Emoji, req.Target)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	h.hub.Broadcast("cash_goals_updated", nil)
	writeJSON(w, http.StatusCreated, goal)
}

func (h *SandersCashHandler) DeleteGoal(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	owner, err := h.svc.GoalOwner(r.Context(), id)
	if err != nil {
		writeError(w, http.StatusNotFound, "goal not found")
		return
	}
	if !canActFor(auth.UserFromContext(r.Context()), owner, "sanders_cash.award") {
		writeError(w, http.StatusForbidden, "you can only remove your own goals")
		return
	}
	if err := h.svc.DeleteGoal(r.Context(), id); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to remove goal")
		return
	}
	h.hub.Broadcast("cash_goals_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (h *SandersCashHandler) Insights(w http.ResponseWriter, r *http.Request) {
	insights, err := h.svc.Insights(r.Context(), time.Now().In(h.loc))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load cash insights")
		return
	}
	writeJSON(w, http.StatusOK, insights)
}

func (h *SandersCashHandler) broadcastAccounts() { broadcastCashAccounts(h.hub, h.svc) }
