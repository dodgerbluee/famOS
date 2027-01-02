package api

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type SeerrHandler struct {
	svc *service.SeerrService
}

func NewSeerrHandler(svc *service.SeerrService) *SeerrHandler {
	return &SeerrHandler{svc: svc}
}

func (h *SeerrHandler) GetRequests(w http.ResponseWriter, r *http.Request) {
	status, err := h.svc.GetRequests(r.Context())
	if errors.Is(err, service.ErrNoSeerr) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		logs.Warnf("media requests: %v", err)
		writeError(w, http.StatusServiceUnavailable, "the media request service is not answering")
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (h *SeerrHandler) Approve(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(chi.URLParam(r, "id"))
	if err != nil || id < 1 {
		writeError(w, http.StatusBadRequest, "invalid request id")
		return
	}
	err = h.svc.Approve(r.Context(), id)
	switch {
	case err == nil:
		writeJSON(w, http.StatusOK, map[string]string{"status": "approved"})
	case errors.Is(err, service.ErrNoSeerr), errors.Is(err, service.ErrSeerrGone):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, service.ErrSeerrAnswered):
		writeError(w, http.StatusConflict, err.Error())
	default:
		logs.Warnf("approve media request %d: %v", id, err)
		writeError(w, http.StatusServiceUnavailable, "the media request service did not approve it. Try again")
	}
}
