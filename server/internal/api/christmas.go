package api

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

// Artwork is intentionally independent of Smart. The whole family can enjoy
// the paintings without receiving a floor plan, device list or connection.
type christmasArt struct {
	Version int    `json:"version"`
	Room    string `json:"room"`
	Eve     string `json:"eve"`
	Day     string `json:"day"`
	RoomEve string `json:"roomEve"`
	RoomDay string `json:"roomDay"`
}

func (a christmasArt) valid() bool {
	if a.Version != 1 || strings.TrimSpace(a.Room) == "" || len(a.Room) > 160 {
		return false
	}
	for _, image := range []string{a.Eve, a.Day, a.RoomEve, a.RoomDay} {
		data, ok := strings.CutPrefix(image, "data:image/webp;base64,")
		if !ok {
			return false
		}
		raw, err := base64.StdEncoding.DecodeString(data)
		if err != nil || len(raw) < 20 || string(raw[:4]) != "RIFF" || string(raw[8:12]) != "WEBP" {
			return false
		}
	}
	return true
}

func christmasRoutes(database *db.DB, hub *Hub) func(chi.Router) {
	return func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Cache-Control", "private, no-store")
				u := auth.UserFromContext(r.Context())
				if u == nil || u.FamilyID == "" {
					writeError(w, 403, "Family session required")
					return
				}
				if r.Method != "GET" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
					writeError(w, 415, "JSON required")
					return
				}
				next.ServeHTTP(w, r)
			})
		})
		r.Get("/art", func(w http.ResponseWriter, r *http.Request) {
			var raw string
			err := database.QueryRowContext(r.Context(), "SELECT artwork FROM christmas_art WHERE family_id=?", auth.UserFromContext(r.Context()).FamilyID).Scan(&raw)
			if errors.Is(err, sql.ErrNoRows) {
				writeJSON(w, 200, nil)
				return
			}
			if err != nil {
				writeError(w, 500, "Could not load Christmas artwork")
				return
			}
			writeJSON(w, 200, json.RawMessage(raw))
		})
		changeArt := func(w http.ResponseWriter, r *http.Request) {
			u := auth.UserFromContext(r.Context())
			if u.Role != "admin" || u.SessionType != "user" {
				writeError(w, 403, "Admin login required")
				return
			}
			var err error
			if r.Method == "DELETE" {
				_, err = database.ExecContext(r.Context(), "DELETE FROM christmas_art WHERE family_id=?", u.FamilyID)
			} else {
				r.Body = http.MaxBytesReader(w, r.Body, 6<<20)
				var art christmasArt
				if readJSON(r, &art) != nil || !art.valid() {
					writeError(w, 400, "Choose a Christmas artwork file under 6 MB")
					return
				}
				data, _ := json.Marshal(art)
				_, err = database.ExecContext(r.Context(), "INSERT INTO christmas_art(family_id,artwork) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET artwork=excluded.artwork", u.FamilyID, string(data))
			}
			if err != nil {
				writeError(w, 500, "Could not save artwork")
				return
			}
			hub.Broadcast("christmas_art_updated", nil)
			writeJSON(w, 200, map[string]bool{"ok": true})
		}
		r.Put("/art", changeArt)
		r.Delete("/art", changeArt)

	}
}
