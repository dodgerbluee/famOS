package api

import (
	"database/sql"
	"errors"
	"net/http"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type RewardsHandler struct {
	svc  *service.RewardsService
	cash *service.SandersCashService
	hub  *Hub
}

func NewRewardsHandler(svc *service.RewardsService, cash *service.SandersCashService, hub *Hub) *RewardsHandler {
	return &RewardsHandler{svc: svc, cash: cash, hub: hub}
}

func (h *RewardsHandler) ListRewards(w http.ResponseWriter, r *http.Request) {
	activeOnly := r.URL.Query().Get("active") == "true"
	rewards, err := h.svc.ListRewards(activeOnly)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list rewards")
		return
	}
	if rewards == nil {
		rewards = []service.Reward{}
	}
	writeJSON(w, http.StatusOK, rewards)
}

func (h *RewardsHandler) CreateReward(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Cost        int    `json:"cost"`
		ImageURL    string `json:"imageUrl"`
		Category    string `json:"category"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := checkReward(&req.Name, &req.Description, &req.Category, &req.ImageURL, &req.Cost); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	reward, err := h.svc.CreateReward(req.Name, req.Description, req.Cost, req.ImageURL, req.Category)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create reward")
		return
	}

	h.hub.Broadcast("rewards_updated", nil)
	writeJSON(w, http.StatusCreated, reward)
}

func (h *RewardsHandler) UpdateReward(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Cost        *int    `json:"cost"`
		ImageURL    *string `json:"imageUrl"`
		Category    *string `json:"category"`
		Active      *bool   `json:"active"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := checkReward(req.Name, req.Description, req.Category, req.ImageURL, req.Cost); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := h.svc.UpdateReward(id, req.Name, req.Description, req.Cost, req.ImageURL, req.Category, req.Active); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "reward not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to update reward")
		return
	}

	h.hub.Broadcast("rewards_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

func (h *RewardsHandler) DeleteReward(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.svc.DeleteReward(id); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "reward not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to delete reward")
		return
	}
	h.hub.Broadcast("rewards_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (h *RewardsHandler) RequestRedemption(w http.ResponseWriter, r *http.Request) {
	var req struct {
		RewardID string `json:"rewardId"`
		MemberID string `json:"memberId"`
		PhotoURL string `json:"photoUrl"`
		Approve  bool   `json:"approve"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	user := auth.UserFromContext(r.Context())
	if user.Role == "kid" && user.MemberID != req.MemberID {
		writeError(w, http.StatusForbidden, "you can only ask for your own rewards")
		return
	}

	if err := checkPicture(req.PhotoURL); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	redemption, err := h.svc.RequestRedemption(req.RewardID, req.MemberID, user.MemberID, req.PhotoURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// An adult choosing a reward for a kid is the approval.
	if req.Approve && auth.HasPermission(user, "rewards.resolve") {
		if err := h.svc.ResolveRedemption(redemption.ID, user.MemberID, "approved"); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		redemption.Status = "approved"
		broadcastCashAccounts(h.hub, h.cash)
	}

	h.hub.Broadcast("redemptions_updated", nil)
	writeJSON(w, http.StatusCreated, redemption)
}

func (h *RewardsHandler) ResolveRedemption(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req struct {
		Status string `json:"status"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := h.svc.ResolveRedemption(id, auth.UserFromContext(r.Context()).MemberID, req.Status); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.hub.Broadcast("redemptions_updated", nil)
	broadcastCashAccounts(h.hub, h.cash)
	writeJSON(w, http.StatusOK, map[string]string{"status": req.Status})
}

// WithdrawRedemption lets someone take back a request nobody has answered yet.
func (h *RewardsHandler) WithdrawRedemption(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	owner := user.MemberID
	if auth.HasPermission(user, "rewards.resolve") {
		owner = ""
	}
	if err := h.svc.WithdrawRedemption(chi.URLParam(r, "id"), owner); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "that request was already answered, or someone else asked for it")
			return
		}
		writeError(w, http.StatusInternalServerError, "could not take the request back")
		return
	}
	h.hub.Broadcast("redemptions_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "withdrawn"})
}

func (h *RewardsHandler) ListRedemptions(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	redemptions, err := h.svc.ListRedemptions(status)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list redemptions")
		return
	}
	if redemptions == nil {
		redemptions = []service.RedemptionWithDetails{}
	}
	writeJSON(w, http.StatusOK, redemptions)
}
