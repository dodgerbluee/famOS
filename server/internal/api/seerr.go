package api

import (
	"errors"
	"net/http"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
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
