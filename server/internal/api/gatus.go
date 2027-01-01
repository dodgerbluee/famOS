package api

import (
	"errors"
	"net/http"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

type GatusHandler struct {
	svc *service.GatusService
}

func NewGatusHandler(svc *service.GatusService) *GatusHandler {
	return &GatusHandler{svc: svc}
}

func (h *GatusHandler) GetStatus(w http.ResponseWriter, r *http.Request) {
	status, err := h.svc.GetStatus(r.Context())
	if errors.Is(err, service.ErrNoGatus) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		logs.Warnf("service status: %v", err)
		writeError(w, http.StatusServiceUnavailable, "the status page is not answering")
		return
	}
	writeJSON(w, http.StatusOK, status)
}
