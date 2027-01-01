package api

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const immichKeyMask = "••••••••"

type ImmichHandler struct {
	svc *service.ImmichService
	hub *Hub
}

func NewImmichHandler(svc *service.ImmichService, hub *Hub) *ImmichHandler {
	return &ImmichHandler{svc: svc, hub: hub}
}

// ── Screensaver feed + asset proxy ──

func (h *ImmichHandler) GetAlbum(w http.ResponseWriter, r *http.Request) {
	photos, err := h.svc.GetAlbumPhotos(r.Context())
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, photos)
}

func (h *ImmichHandler) ProxyAsset(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	sourceID := r.URL.Query().Get("source")
	size := r.URL.Query().Get("size")
	body, contentType, err := h.svc.ProxyAsset(r.Context(), sourceID, id, size)
	if errors.Is(err, service.ErrImmichPhotoNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	defer body.Close()

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Cache-Control", "private, no-store")
	io.Copy(w, body)
}

func (h *ImmichHandler) ProxyMotion(w http.ResponseWriter, r *http.Request) {
	resp, err := h.svc.ProxyMotion(r.Context(), r.URL.Query().Get("source"), chi.URLParam(r, "id"), r.Header.Get("Range"))
	if errors.Is(err, service.ErrImmichMotionNotFound) {
		writeError(w, http.StatusNotFound, "Live Photo clip not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, "Live Photo clip unavailable")
		return
	}
	defer resp.Body.Close()

	switch resp.StatusCode {
	case http.StatusOK, http.StatusPartialContent, http.StatusRequestedRangeNotSatisfiable:
		for _, name := range []string{"Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"} {
			if value := resp.Header.Get(name); value != "" {
				w.Header().Set(name, value)
			}
		}
		w.Header().Set("Cache-Control", "private, no-store")
		w.WriteHeader(resp.StatusCode)
		io.Copy(w, resp.Body)
	default:
		writeError(w, http.StatusBadGateway, "Live Photo clip unavailable")
	}
}

// ── Photo reports ──

// ReportPhoto records the photo on screen at this moment. Any signed-in
// session may report; the album name and photo date come from the album data.
func (h *ImmichHandler) ReportPhoto(w http.ResponseWriter, r *http.Request) {
	var req struct {
		AssetID  string `json:"assetId"`
		SourceID string `json:"sourceId"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.AssetID) == "" || strings.TrimSpace(req.SourceID) == "" {
		writeError(w, http.StatusBadRequest, "assetId and sourceId are required")
		return
	}

	report, created, err := h.svc.ReportPhoto(r.Context(), req.SourceID, req.AssetID)
	if errors.Is(err, service.ErrImmichPhotoNotFound) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	if created {
		writeJSON(w, http.StatusCreated, report)
		return
	}
	writeJSON(w, http.StatusOK, report)
}

func (h *ImmichHandler) ListReports(w http.ResponseWriter, r *http.Request) {
	reports, err := h.svc.ListPendingReports(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, reports)
}

func (h *ImmichHandler) IgnoreReport(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.ResolveReport(chi.URLParam(r, "id")); err != nil {
		if errors.Is(err, service.ErrImmichReportNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// RemoveReport takes the reported photo out of its Immich album. The hub
// tells every running screensaver the album changed, so it stops showing the
// photo straight away.
func (h *ImmichHandler) RemoveReport(w http.ResponseWriter, r *http.Request) {
	if err := h.svc.RemoveReport(r.Context(), chi.URLParam(r, "id")); err != nil {
		var removalErr *service.AlbumRemovalError
		switch {
		case errors.As(err, &removalErr):
			writeError(w, http.StatusBadGateway, removalErr.Message)
		case errors.Is(err, service.ErrImmichReportNotFound):
			writeError(w, http.StatusNotFound, err.Error())
		default:
			writeError(w, http.StatusInternalServerError, err.Error())
		}
		return
	}
	if h.hub != nil {
		h.hub.Broadcast("immich_album_updated", nil)
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// ── Source CRUD ──

func (h *ImmichHandler) ListSources(w http.ResponseWriter, r *http.Request) {
	sources, err := h.svc.ListSources()
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	for i := range sources {
		if sources[i].APIKey != "" {
			sources[i].APIKey = immichKeyMask
		}
	}
	writeJSON(w, http.StatusOK, sources)
}

type immichSourceReq struct {
	Name    string `json:"name"`
	URL     string `json:"url"`
	APIKey  string `json:"apiKey"`
	AlbumID string `json:"albumId"`
	Enabled *bool  `json:"enabled"`
}

func (h *ImmichHandler) CreateSource(w http.ResponseWriter, r *http.Request) {
	var req immichSourceReq
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "url is required")
		return
	}
	if req.Name == "" {
		req.Name = "Immich Album"
	}

	id := uuid.NewString()
	enabled := 1
	if req.Enabled != nil && !*req.Enabled {
		enabled = 0
	}
	_, err := h.svc.CreateSource(id, req.Name, req.URL, req.APIKey, req.AlbumID, enabled == 1)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.svc.InvalidateCache()
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (h *ImmichHandler) UpdateSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req immichSourceReq
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.URL != "" && strings.TrimSpace(req.URL) == "" {
		writeError(w, http.StatusBadRequest, "url cannot be blank")
		return
	}

	// Preserve the stored key when the client echoes back the masked value.
	apiKey := req.APIKey
	if apiKey == immichKeyMask {
		apiKey = ""
	}

	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}

	_, err := h.svc.UpdateSource(id, req.Name, req.URL, apiKey, req.AlbumID, req.Enabled != nil, enabled)
	if errors.Is(err, service.ErrKeyNeeded) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.svc.InvalidateCache()
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *ImmichHandler) DeleteSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.svc.DeleteSource(id); err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	h.svc.InvalidateCache()
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// ── Connection tests ──

func (h *ImmichHandler) TestSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	result := h.svc.TestSource(r.Context(), id)
	writeJSON(w, http.StatusOK, result)
}

func (h *ImmichHandler) TestConfig(w http.ResponseWriter, r *http.Request) {
	var req struct {
		URL     string `json:"url"`
		APIKey  string `json:"apiKey"`
		AlbumID string `json:"albumId"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	result := h.svc.TestConfig(r.Context(), req.URL, req.APIKey, req.AlbumID)
	writeJSON(w, http.StatusOK, result)
}
