package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/go-chi/chi/v5"
)

// Christmas illustrations stay on the host under data/christmas/. They are
// never committed; the handler only serves this allowlist.
var christmasAssets = map[string]string{
	"eve.webp":         "image/webp",
	"day.webp":         "image/webp",
	"living-eve.webp":  "image/webp",
	"living-day.webp":  "image/webp",
	"sprites.webp":     "image/webp",
	"eve.png":          "image/png",
	"day.png":          "image/png",
	"living-eve.png":   "image/png",
	"living-day.png":   "image/png",
	"sprites.png":      "image/png",
}

type ChristmasHandler struct {
	dir string
}

func NewChristmasHandler(dataDir string) *ChristmasHandler {
	return &ChristmasHandler{dir: filepath.Join(dataDir, "christmas")}
}

func (h *ChristmasHandler) Status(w http.ResponseWriter, r *http.Request) {
	present := map[string]bool{}
	for name := range christmasAssets {
		if _, err := os.Stat(filepath.Join(h.dir, name)); err == nil {
			present[name] = true
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"eve":        present["eve.webp"] || present["eve.png"],
		"day":        present["day.webp"] || present["day.png"],
		"livingEve":  present["living-eve.webp"] || present["living-eve.png"],
		"livingDay":  present["living-day.webp"] || present["living-day.png"],
		"sprites":    present["sprites.webp"] || present["sprites.png"],
		"files":      present,
	})
}

func (h *ChristmasHandler) Serve(w http.ResponseWriter, r *http.Request) {
	filename := chi.URLParam(r, "filename")
	if strings.Contains(filename, "..") || strings.Contains(filename, "/") || strings.Contains(filename, "\\") {
		http.NotFound(w, r)
		return
	}
	contentType, ok := christmasAssets[filename]
	if !ok {
		http.NotFound(w, r)
		return
	}
	path := filepath.Join(h.dir, filename)
	if _, err := os.Stat(path); err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", contentType)
	http.ServeFile(w, r, path)
}
