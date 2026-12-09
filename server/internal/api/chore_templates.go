package api

import (
	"database/sql"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/service"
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
	if req.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}
	if len(req.AssignedMembers) == 0 {
		writeError(w, http.StatusBadRequest, "at least one assigned member is required")
		return
	}

	tmpl, err := h.svc.CreateTemplate(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create chore template: "+err.Error())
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

	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" || len(req.AssignedMembers) == 0 {
		writeError(w, http.StatusBadRequest, "a title and at least one assigned kid are required")
		return
	}
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	tmpl, err := h.svc.UpdateTemplate(r.Context(), id, user.FamilyID, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "failed to update chore: "+err.Error())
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
