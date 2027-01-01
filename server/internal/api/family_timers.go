package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type FamilyTimer struct {
	ID               string `json:"id"`
	Title            string `json:"title"`
	Icon             string `json:"icon"`
	EndsAt           string `json:"endsAt"`
	RemainingSeconds int    `json:"remainingSeconds"`
	Status           string `json:"status"`
}

type timerRequest struct {
	Title           string `json:"title"`
	Icon            string `json:"icon"`
	DurationSeconds int    `json:"durationSeconds"`
	Action          string `json:"action"`
}

// secondsUntil rounds up, so a timer is not called finished before it is.
func secondsUntil(end, now time.Time) int {
	return max(0, int((end.Sub(now)+time.Second-1)/time.Second))
}

func (h *FamilyBoardHandler) ListTimers(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	rows, err := h.db.Query(`SELECT id, title, icon, ends_at, paused_remaining, status
		FROM family_timers WHERE family_id = ? ORDER BY updated_at DESC`, user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list timers")
		return
	}
	defer rows.Close()
	now := time.Now().UTC()
	result := []FamilyTimer{}
	for rows.Next() {
		var timer FamilyTimer
		var paused int
		if rows.Scan(&timer.ID, &timer.Title, &timer.Icon, &timer.EndsAt, &paused, &timer.Status) != nil {
			writeError(w, http.StatusInternalServerError, "failed to read timers")
			return
		}
		if timer.Status == "paused" {
			timer.RemainingSeconds = paused
		} else if endsAt, parseErr := time.Parse(time.RFC3339Nano, timer.EndsAt); parseErr == nil {
			timer.RemainingSeconds = secondsUntil(endsAt, now)
		}
		if timer.RemainingSeconds == 0 && timer.Status == "running" {
			timer.Status = "complete"
		}
		result = append(result, timer)
	}
	writeJSON(w, http.StatusOK, result)
}

func (h *FamilyBoardHandler) CreateTimer(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req timerRequest
	if !readChecked(w, r, &req, func() error {
		if req.DurationSeconds < 1 || req.DurationSeconds > 7*24*60*60 {
			return errors.New("a timer can run from one second to a week")
		}
		return firstError(cleanTitle(&req.Title, "a name"), checkIcon(req.Icon))
	}) {
		return
	}
	if strings.TrimSpace(req.Icon) == "" {
		req.Icon = "⏱️"
	}
	id := uuid.NewString()
	endsAt := time.Now().UTC().Add(time.Duration(req.DurationSeconds) * time.Second).Format(time.RFC3339Nano)
	_, err := h.db.Exec(`INSERT INTO family_timers(id, family_id, title, icon, ends_at, created_by)
		VALUES (?, ?, ?, ?, ?, ?)`, id, user.FamilyID, strings.TrimSpace(req.Title), req.Icon, endsAt, user.MemberID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create timer")
		return
	}
	h.hub.Broadcast("timers_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (h *FamilyBoardHandler) UpdateTimer(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	id := chi.URLParam(r, "id")
	var req timerRequest
	if readJSON(r, &req) != nil || (req.Action != "pause" && req.Action != "resume" && req.Action != "restart") {
		writeError(w, http.StatusBadRequest, "invalid timer action")
		return
	}
	// One transaction, so two screens cannot both act on the same state.
	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update timer")
		return
	}
	defer tx.Rollback()
	var endsRaw, status string
	var paused int
	if err := tx.QueryRow(`SELECT ends_at, paused_remaining, status FROM family_timers WHERE id = ? AND family_id = ?`, id, user.FamilyID).Scan(&endsRaw, &paused, &status); err != nil {
		writeError(w, http.StatusNotFound, "timer not found")
		return
	}
	now := time.Now().UTC()
	switch req.Action {
	case "pause":
		if status == "running" {
			if endsAt, err := time.Parse(time.RFC3339Nano, endsRaw); err == nil {
				if !endsAt.After(now) {
					// It rang while someone reached for pause. Leave it finished.
					writeJSON(w, http.StatusOK, map[string]bool{"updated": false})
					return
				}
				paused = secondsUntil(endsAt, now)
			}
		}
		status = "paused"
	case "resume":
		if status != "paused" || paused < 1 {
			writeError(w, http.StatusBadRequest, "timer cannot be resumed")
			return
		}
		endsRaw = now.Add(time.Duration(paused) * time.Second).Format(time.RFC3339Nano)
		paused = 0
		status = "running"
	case "restart":
		if req.DurationSeconds < 1 || req.DurationSeconds > 7*24*60*60 {
			writeError(w, http.StatusBadRequest, "invalid timer duration")
			return
		}
		endsRaw = now.Add(time.Duration(req.DurationSeconds) * time.Second).Format(time.RFC3339Nano)
		paused = 0
		status = "running"
	}
	_, err = tx.Exec(`UPDATE family_timers SET ends_at = ?, paused_remaining = ?, status = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ? AND family_id = ?`, endsRaw, paused, status, id, user.FamilyID)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update timer")
		return
	}
	h.hub.Broadcast("timers_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]bool{"updated": true})
}

func (h *FamilyBoardHandler) DeleteTimer(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	result, err := h.db.Exec(`DELETE FROM family_timers WHERE id = ? AND family_id = ?`, chi.URLParam(r, "id"), user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete timer")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "timer not found")
		return
	}
	h.hub.Broadcast("timers_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}
