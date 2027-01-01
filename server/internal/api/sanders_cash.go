package api

import (
	"encoding/json"
	"net/http"
	"strconv"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type SandersCashHandler struct {
	svc *service.SandersCashService
	hub *Hub
	loc *time.Location
}

// broadcastCashAccounts pushes fresh balances to every open screen.
func broadcastCashAccounts(hub *Hub, cash *service.SandersCashService) {
	accounts, err := cash.ListAccounts()
	if err != nil {
		return
	}
	if accounts == nil {
		accounts = []service.AccountWithMember{}
	}
	hub.Broadcast("sanders_cash_accounts", accounts)
}

func NewSandersCashHandler(svc *service.SandersCashService, hub *Hub, loc *time.Location) *SandersCashHandler {
	return &SandersCashHandler{svc: svc, hub: hub, loc: loc}
}

func (h *SandersCashHandler) ListAccounts(w http.ResponseWriter, r *http.Request) {
	accounts, err := h.svc.ListAccounts()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list accounts")
		return
	}
	if accounts == nil {
		accounts = []service.AccountWithMember{}
	}
	writeJSON(w, http.StatusOK, accounts)
}

func (h *SandersCashHandler) GetAccount(w http.ResponseWriter, r *http.Request) {
	memberID := chi.URLParam(r, "memberId")
	account, err := h.svc.GetAccount(memberID)
	if err != nil {
		writeError(w, http.StatusNotFound, "account not found")
		return
	}
	writeJSON(w, http.StatusOK, account)
}

func (h *SandersCashHandler) CreateTransaction(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AccountID string   `json:"accountId"`
		Amount    int      `json:"amount"`
		Type      string   `json:"type"`
		Reason    string   `json:"reason"`
		PhotoURL  string   `json:"photoUrl"`
		PhotoURLs []string `json:"photoUrls"`
		Date      string   `json:"date"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.Amount == 0 {
		writeError(w, http.StatusBadRequest, "amount cannot be zero")
		return
	}
	if err := checkAmount(req.Amount); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Type != "earn" && req.Type != "spend" && req.Type != "adjust" {
		writeError(w, http.StatusBadRequest, "type must be earn, spend, or adjust")
		return
	}
	if err := cleanTitle(&req.Reason, "a reason"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := checkPastDate(req.Date, "the date", h.loc); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := checkPicture(append(req.PhotoURLs, req.PhotoURL)...); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// Build photo storage: prefer photoUrls array, fall back to single photoUrl
	photoStore := req.PhotoURL
	if len(req.PhotoURLs) > 0 {
		encoded, _ := json.Marshal(req.PhotoURLs)
		photoStore = string(encoded)
	} else if req.PhotoURL != "" {
		encoded, _ := json.Marshal([]string{req.PhotoURL})
		photoStore = string(encoded)
	}

	// Noon at home is that day in every list, whatever the household's timezone.
	var day time.Time
	if req.Date != "" {
		day, _ = time.ParseInLocation(time.DateOnly, req.Date, h.loc)
		day = day.Add(12 * time.Hour)
	}
	txn, err := h.svc.CreateTransaction(req.AccountID, req.Amount, req.Type, req.Reason, auth.UserFromContext(r.Context()).MemberID, photoStore, day)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.hub.Broadcast("sanders_cash_transaction", txn)

	h.broadcastAccounts()

	writeJSON(w, http.StatusCreated, txn)
}

func (h *SandersCashHandler) DeleteTransaction(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.svc.DeleteTransaction(id); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.broadcastAccounts()

	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (h *SandersCashHandler) UpdateTransaction(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req struct {
		Amount    *int      `json:"amount"`
		Reason    *string   `json:"reason"`
		PhotoURL  *string   `json:"photoUrl"`
		PhotoURLs *[]string `json:"photoUrls"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.Amount != nil && *req.Amount == 0 {
		writeError(w, http.StatusBadRequest, "amount cannot be zero")
		return
	}
	if req.Reason != nil {
		if err := cleanTitle(req.Reason, "a reason"); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	var pictures []string
	if req.PhotoURLs != nil {
		pictures = *req.PhotoURLs
	} else if req.PhotoURL != nil {
		pictures = []string{*req.PhotoURL}
	}
	if err := checkPicture(pictures...); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	if req.Amount != nil {
		if err := checkAmount(*req.Amount); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	// If photoUrls is provided, encode as JSON for storage
	var photoStore *string
	if req.PhotoURLs != nil {
		encoded, _ := json.Marshal(*req.PhotoURLs)
		s := string(encoded)
		if len(*req.PhotoURLs) == 0 {
			s = ""
		}
		photoStore = &s
	} else if req.PhotoURL != nil {
		if *req.PhotoURL == "" {
			photoStore = req.PhotoURL
		} else {
			encoded, _ := json.Marshal([]string{*req.PhotoURL})
			s := string(encoded)
			photoStore = &s
		}
	}

	txn, err := h.svc.UpdateTransaction(id, req.Amount, req.Reason, photoStore)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.hub.Broadcast("sanders_cash_transaction", txn)
	h.broadcastAccounts()

	writeJSON(w, http.StatusOK, txn)
}

func (h *SandersCashHandler) GetTransactions(w http.ResponseWriter, r *http.Request) {
	accountID := chi.URLParam(r, "accountId")
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 50
	}
	limit = min(limit, 1000)

	txns, err := h.svc.GetTransactions(accountID, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to get transactions")
		return
	}
	if txns == nil {
		txns = []service.TransactionWithNames{}
	}
	writeJSON(w, http.StatusOK, txns)
}

func (h *SandersCashHandler) QuickAward(w http.ResponseWriter, r *http.Request) {
	memberID := chi.URLParam(r, "memberId")

	var req struct {
		Amount int    `json:"amount"`
		Reason string `json:"reason"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if req.Amount <= 0 {
		writeError(w, http.StatusBadRequest, "a positive amount is required")
		return
	}
	if err := cleanTitle(&req.Reason, "a reason"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	if err := checkAmount(req.Amount); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	account, err := h.svc.GetAccountByMemberID(memberID)
	if err != nil {
		writeError(w, http.StatusNotFound, "account not found for member")
		return
	}

	txn, err := h.svc.CreateTransaction(account.ID, req.Amount, "earn", req.Reason, auth.UserFromContext(r.Context()).MemberID, "", time.Time{})
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	h.hub.Broadcast("sanders_cash_transaction", txn)

	h.broadcastAccounts()

	writeJSON(w, http.StatusCreated, txn)
}
