package api

import (
	"database/sql"
	"errors"
	"net/http"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type ChoreTemplatesHandler struct {
	svc *service.ChoreTemplateService
	hub *Hub
}

func NewChoreTemplatesHandler(svc *service.ChoreTemplateService, hub *Hub) *ChoreTemplatesHandler {
	return &ChoreTemplatesHandler{svc: svc, hub: hub}
}

func (h *ChoreTemplatesHandler) List(w http.ResponseWriter, r *http.Request) {
	var day time.Time
	if value := r.URL.Query().Get("date"); value != "" {
		var err error
		day, err = h.svc.ParseDay(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid chore date")
			return
		}
	}
	templates, err := h.svc.ListTemplatesForDay(r.Context(), day)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list chore templates")
		return
	}
	writeJSON(w, http.StatusOK, templates)
}

func (h *ChoreTemplatesHandler) History(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	var end time.Time
	if value := r.URL.Query().Get("end"); value != "" {
		var err error
		end, err = h.svc.ParseDay(value)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid history end date")
			return
		}
	}
	result, err := h.svc.ChoreHistory(r.Context(), user.FamilyID, r.URL.Query().Get("id"), end)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "chore not found")
	} else if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load chore history")
	} else {
		writeJSON(w, http.StatusOK, result)
	}
}

func (h *ChoreTemplatesHandler) checkChore(req *service.CreateTemplateRequest) error {
	if err := firstError(cleanTitle(&req.Title, "a title"), checkIcon(req.Icon)); err != nil {
		return err
	}
	switch req.Recurrence {
	case "", "daily", "weekly", "once", "custom":
	default:
		return errors.New("choose daily, weekly or once")
	}
	var err error
	if req.Weekdays, err = service.CleanWeekdays(req.Recurrence, req.Weekdays); err != nil {
		return err
	}
	if req.FirstDay != "" {
		if _, err := time.Parse(time.DateOnly, req.FirstDay); err != nil {
			return errors.New("the day is not a valid date")
		}
		if req.FirstDay < h.svc.Today() {
			return errors.New("the day cannot be in the past")
		}
	}
	if req.RewardAmount < 0 {
		return errors.New("a reward cannot be below zero")
	}
	if len(req.AssignedMembers) == 0 {
		return errors.New("choose at least one kid")
	}
	return checkAmount(req.RewardAmount)
}

func (h *ChoreTemplatesHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req service.CreateTemplateRequest
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Recurrence == "custom" {
		writeError(w, http.StatusBadRequest, "choose a frequency")
		return
	}
	if err := h.checkChore(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	tmpl, err := h.svc.CreateTemplate(r.Context(), req)
	if err != nil {
		if errors.Is(err, service.ErrChoreMembers) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		logs.Warnf("create chore: %v", err)
		writeError(w, http.StatusInternalServerError, "could not save this chore")
		return
	}

	h.broadcastTemplates()
	writeJSON(w, http.StatusCreated, tmpl)
}

func (h *ChoreTemplatesHandler) Update(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req service.CreateTemplateRequest
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := h.checkChore(&req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	tmpl, err := h.svc.UpdateTemplate(r.Context(), id, user.FamilyID, req)
	var bad service.BadChore
	switch {
	case errors.As(err, &bad):
		writeError(w, http.StatusBadRequest, bad.Error())
		return
	case errors.Is(err, sql.ErrNoRows):
		writeError(w, http.StatusNotFound, "this chore or one of its kids was removed")
		return
	case err != nil:
		logs.Warnf("update chore: %v", err)
		writeError(w, http.StatusBadGateway, "not everything was changed. Save it again to finish")
		return
	}

	h.broadcastTemplates()
	writeJSON(w, http.StatusOK, tmpl)
}

func (h *ChoreTemplatesHandler) Delete(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	user := auth.UserFromContext(r.Context())
	if err := h.svc.DeleteTemplate(r.Context(), id, user.FamilyID); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, http.StatusNotFound, "chore not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to remove chore")
		}
		return
	}
	h.broadcastTemplates()
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (h *ChoreTemplatesHandler) broadcastTemplates() {
	templates, err := h.svc.ListTemplates()
	if err == nil {
		h.hub.Broadcast("chore_templates_updated", templates)
	}
}
