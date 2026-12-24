package api

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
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

type christmasTask struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Done  bool   `json:"done"`
}

func christmasDefaults(day int) []christmasTask {
	if day == 24 {
		return []christmasTask{{"stockings", "Hang the stockings", false}, {"cookies", "Set out milk & cookies", false}, {"carrots", "Leave carrots for the reindeer", false}}
	}
	return []christmasTask{{"photo", "Take a family photo", false}, {"call", "Call the grandparents", false}, {"thanks", "Write a thank-you note", false}}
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
		tasks := func(w http.ResponseWriter, r *http.Request) {
			family := auth.UserFromContext(r.Context()).FamilyID
			date := chi.URLParam(r, "date")
			d, err := time.Parse(time.DateOnly, date)
			if err != nil || d.Month() != 12 || (d.Day() != 24 && d.Day() != 25) {
				writeError(w, 400, "Choose December 24 or 25")
				return
			}
			defaults := christmasDefaults(d.Day())
			if r.Method == "PUT" {
				r.Body = http.MaxBytesReader(w, r.Body, 2048)
				var task christmasTask
				if readJSON(r, &task) != nil {
					writeError(w, 400, "Invalid task")
					return
				}
				task.Title = strings.TrimSpace(task.Title)
				if task.ID == "" {
					if task.Title == "" || utf8.RuneCountInString(task.Title) > 70 {
						writeError(w, 400, "Enter a task up to 70 characters")
						return
					}
					task.ID = uuid.NewString()
					_, err = database.ExecContext(r.Context(), "INSERT INTO christmas_tasks(family_id,holiday,id,title,done) VALUES(?,?,?,?,0)", family, date, task.ID, task.Title)
				} else {
					// A check mark changes just one row. Updates on other screens are preserved.
					title := ""
					for _, item := range defaults {
						if item.ID == task.ID {
							title = item.Title
						}
					}
					if title != "" {
						_, err = database.ExecContext(r.Context(), "INSERT INTO christmas_tasks(family_id,holiday,id,title,done) VALUES(?,?,?,?,?) ON CONFLICT(family_id,holiday,id) DO UPDATE SET done=excluded.done", family, date, task.ID, title, task.Done)
					} else {
						var result sql.Result
						result, err = database.ExecContext(r.Context(), "UPDATE christmas_tasks SET done=? WHERE family_id=? AND holiday=? AND id=?", task.Done, family, date, task.ID)
						if err == nil {
							if n, _ := result.RowsAffected(); n == 0 {
								writeError(w, 404, "Unknown task")
								return
							}
						}
					}
				}
				if err != nil {
					writeError(w, 500, "Could not save task")
					return
				}
				hub.Broadcast("christmas_tasks_updated", nil)
			}
			rows, err := database.QueryContext(r.Context(), "SELECT id,title,done FROM christmas_tasks WHERE family_id=? AND holiday=? ORDER BY rowid", family, date)
			if err != nil {
				writeError(w, 500, "Could not load checklist")
				return
			}
			defer rows.Close()
			items := defaults
			for rows.Next() {
				var task christmasTask
				if err := rows.Scan(&task.ID, &task.Title, &task.Done); err != nil {
					writeError(w, 500, "Could not load checklist")
					return
				}
				found := false
				for i, item := range defaults {
					if task.ID == item.ID {
						items[i].Done = task.Done
						found = true
						break
					}
				}
				if !found {
					items = append(items, task)
				}
			}
			if rows.Err() != nil {
				writeError(w, 500, "Could not load checklist")
				return
			}
			writeJSON(w, 200, items)
		}
		r.Get("/tasks/{date}", tasks)
		r.Put("/tasks/{date}", tasks)
	}
}
