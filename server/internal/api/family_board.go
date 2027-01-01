package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

const maxDrawingBytes = 2 << 20

type FamilyBoardHandler struct {
	db       *db.DB
	hub      *Hub
	loc      *time.Location
	calendar *service.CalendarService
}

type FamilyNote struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	Content       string `json:"content"`
	Drawing       string `json:"drawing"`
	CreatedBy     string `json:"createdBy"`
	CreatedByName string `json:"createdByName"`
	Pinned        bool   `json:"pinned"`
	Archived      bool   `json:"archived"`
	Shared        bool   `json:"shared"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type noteRequest struct {
	Title    string `json:"title"`
	Content  string `json:"content"`
	Drawing  string `json:"drawing"`
	Pinned   bool   `json:"pinned"`
	Archived bool   `json:"archived"`
	Shared   bool   `json:"shared"`
	// UpdatedAt is the version being changed. Without it the save always wins.
	UpdatedAt string `json:"updatedAt"`
}

func (h *FamilyBoardHandler) ListNotes(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	rows, err := h.db.Query(`SELECT n.id, n.title, n.content, n.drawing, n.created_by,
		COALESCE(m.name, ''), n.pinned, n.archived, n.shared, n.created_at, n.updated_at
		FROM family_notes n LEFT JOIN family_members m ON m.id = n.created_by
		WHERE n.family_id = ? AND (n.created_by = ? OR n.shared) ORDER BY n.pinned DESC, n.updated_at DESC`, user.FamilyID, user.MemberID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list notes")
		return
	}
	defer rows.Close()
	notes := []FamilyNote{}
	for rows.Next() {
		var note FamilyNote
		if err := rows.Scan(&note.ID, &note.Title, &note.Content, &note.Drawing, &note.CreatedBy, &note.CreatedByName, &note.Pinned, &note.Archived, &note.Shared, &note.CreatedAt, &note.UpdatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to read notes")
			return
		}
		notes = append(notes, note)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to read notes")
		return
	}
	writeJSON(w, http.StatusOK, notes)
}

const maxNote = 20_000

func checkNote(req *noteRequest) error {
	if err := cleanTitle(&req.Title, "a title"); err != nil {
		return err
	}
	if utf8.RuneCountInString(req.Content) > maxNote {
		return fmt.Errorf("a note can be at most %d characters", maxNote)
	}
	if len(req.Drawing) > maxDrawingBytes {
		return errors.New("this drawing is too large to save, so start a second note")
	}
	if req.Drawing != "" && !json.Valid([]byte(req.Drawing)) {
		return errors.New("this drawing cannot be read")
	}
	return nil
}

func (h *FamilyBoardHandler) CreateNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req noteRequest
	if !readChecked(w, r, &req, func() error { return checkNote(&req) }) {
		return
	}
	id := uuid.NewString()
	if _, err := h.db.Exec(`INSERT INTO family_notes
		(id, family_id, title, content, drawing, created_by, pinned, archived, shared)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, user.FamilyID, strings.TrimSpace(req.Title), req.Content, req.Drawing, user.MemberID, req.Pinned, req.Archived, req.Shared); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create note")
		return
	}
	h.hub.Broadcast("notes_updated", map[string]string{"familyId": user.FamilyID})
	w.Header().Set("Location", "/api/notes/"+id)
	h.writeNote(w, id, user.FamilyID, user.MemberID, http.StatusCreated)
}

func (h *FamilyBoardHandler) UpdateNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	id := chi.URLParam(r, "id")
	var req noteRequest
	if !readChecked(w, r, &req, func() error { return checkNote(&req) }) {
		return
	}
	// One transaction, so two saves of the same version cannot both win.
	tx, err := h.db.BeginTx(r.Context(), nil)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update note")
		return
	}
	defer tx.Rollback()
	var current, writer string
	var shared bool
	if err := tx.QueryRow(`SELECT updated_at, created_by, shared FROM family_notes
		WHERE id = ? AND family_id = ? AND (created_by = ? OR shared)`, id, user.FamilyID, user.MemberID).Scan(&current, &writer, &shared); err != nil {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	if req.UpdatedAt != "" && current != req.UpdatedAt {
		writeError(w, http.StatusConflict, "this note was changed on another device")
		return
	}
	if writer != user.MemberID && req.Shared != shared {
		writeError(w, http.StatusForbidden, "only the person who wrote a note can stop sharing it")
		return
	}
	_, err = tx.Exec(`UPDATE family_notes SET title = ?, content = ?, drawing = ?, pinned = ?, archived = ?, shared = ?, updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now')
		WHERE id = ?`, strings.TrimSpace(req.Title), req.Content, req.Drawing, req.Pinned, req.Archived, req.Shared, id)
	if err == nil {
		err = tx.Commit()
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update note")
		return
	}
	h.hub.Broadcast("notes_updated", map[string]string{"familyId": user.FamilyID})
	h.writeNote(w, id, user.FamilyID, user.MemberID, http.StatusOK)
}

// DeleteNote removes your own note. Adults can also remove one that was shared.
func (h *FamilyBoardHandler) DeleteNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	adult := user.Role == "admin" || user.Role == "parent"
	result, err := h.db.Exec(`DELETE FROM family_notes WHERE id = ? AND family_id = ? AND (created_by = ? OR (shared AND ?))`,
		chi.URLParam(r, "id"), user.FamilyID, user.MemberID, adult)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete note")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	h.hub.Broadcast("notes_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (h *FamilyBoardHandler) writeNote(w http.ResponseWriter, id, familyID, memberID string, status int) {
	var note FamilyNote
	err := h.db.QueryRow(`SELECT n.id, n.title, n.content, n.drawing, n.created_by,
		COALESCE(m.name, ''), n.pinned, n.archived, n.shared, n.created_at, n.updated_at
		FROM family_notes n LEFT JOIN family_members m ON m.id = n.created_by
		WHERE n.id = ? AND n.family_id = ? AND (n.created_by = ? OR n.shared)`, id, familyID, memberID).Scan(
		&note.ID, &note.Title, &note.Content, &note.Drawing, &note.CreatedBy, &note.CreatedByName,
		&note.Pinned, &note.Archived, &note.Shared, &note.CreatedAt, &note.UpdatedAt)
	if err != nil {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	writeJSON(w, status, note)
}
