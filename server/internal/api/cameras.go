package api

import (
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/go-chi/chi/v5"
)

type CamerasHandler struct {
	client *frigate.Client
	hub    *Hub
	// openURL is where people open Frigate, when that is not where Horizon asks.
	openURL func() string
}

func NewCamerasHandler(client *frigate.Client, hub *Hub) *CamerasHandler {
	return &CamerasHandler{client: client, hub: hub}
}

func (h *CamerasHandler) OpenFrigate(w http.ResponseWriter, r *http.Request) {
	if h.openURL != nil {
		if address := h.openURL(); address != "" {
			http.Redirect(w, r, address, http.StatusFound)
			return
		}
	}
	baseURL := h.client.BaseURL()
	if baseURL == "" {
		writeError(w, http.StatusBadGateway, "Frigate is not configured")
		return
	}

	if err := h.client.Login(r.Context()); err != nil {
		logs.Warnf("frigate open: login failed: %v", err)
	}

	http.Redirect(w, r, baseURL, http.StatusFound)
}

func (h *CamerasHandler) ListCameras(w http.ResponseWriter, r *http.Request) {
	if h.client.BaseURL() == "" {
		writeJSON(w, http.StatusOK, []frigate.Camera{})
		return
	}
	cameras, err := h.client.ListCameras(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, "failed to reach Frigate: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, cameras)
}

func (h *CamerasHandler) GetSnapshot(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	height, _ := strconv.Atoi(r.URL.Query().Get("h"))
	data, contentType, err := h.client.GetSnapshot(r.Context(), name, height)
	if err != nil {
		writeCameraError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Write(data)
}

func (h *CamerasHandler) GetEventThumbnail(w http.ResponseWriter, r *http.Request) {
	eventID := chi.URLParam(r, "eventId")
	data, contentType, err := h.client.GetEventThumbnail(r.Context(), eventID)
	if err != nil {
		writeCameraError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Write(data)
}

// GetEventSnapshot is the picture that the camera kept of an event.
func (h *CamerasHandler) GetEventSnapshot(w http.ResponseWriter, r *http.Request) {
	data, contentType, err := h.client.GetEventSnapshot(r.Context(), chi.URLParam(r, "eventId"))
	if err != nil {
		writeCameraError(w, err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Write(data)
}

// GetEventClip plays what the camera recorded, from any point in it.
func (h *CamerasHandler) GetEventClip(w http.ResponseWriter, r *http.Request) {
	clip, err := h.client.GetEventClip(r.Context(), chi.URLParam(r, "eventId"))
	if err != nil {
		writeCameraError(w, err)
		return
	}
	w.Header().Set("Content-Type", "video/mp4")
	w.Header().Set("Cache-Control", "private, no-store")
	http.ServeContent(w, r, "", time.Time{}, clip.Reader())
}

func writeCameraError(w http.ResponseWriter, err error) {
	if errors.Is(err, frigate.ErrUnknownCamera) || errors.Is(err, frigate.ErrUnknownEvent) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	writeError(w, http.StatusBadGateway, "no picture from the camera server right now")
}

func (h *CamerasHandler) ListEvents(w http.ResponseWriter, r *http.Request) {
	if h.client.BaseURL() == "" {
		writeJSON(w, http.StatusOK, []frigate.Event{})
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 {
		limit = 20
	}
	events, err := h.client.ListEvents(r.Context(), limit)
	if err != nil {
		writeError(w, http.StatusBadGateway, "events error: "+err.Error())
		return
	}
	if events == nil {
		events = []frigate.Event{}
	}
	writeJSON(w, http.StatusOK, events)
}

func (h *CamerasHandler) GetStatus(w http.ResponseWriter, r *http.Request) {
	available := h.client.Available(r.Context())
	writeJSON(w, http.StatusOK, map[string]bool{"available": available, "configured": h.client.BaseURL() != ""})
}
