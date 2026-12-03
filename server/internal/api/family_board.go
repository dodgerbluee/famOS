package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
	"github.com/sandershome/server/internal/service"
)

const maxDrawingBytes = 2 << 20

type FamilyBoardHandler struct {
	db       *db.DB
	hub      *Hub
	loc      *time.Location
	calendar *service.CalendarService
}

type FamilyNote struct {
	ID            string   `json:"id"`
	Title         string   `json:"title"`
	Content       string   `json:"content"`
	Drawing       string   `json:"drawing"`
	CreatedBy     string   `json:"createdBy"`
	CreatedByName string   `json:"createdByName"`
	Pinned        bool     `json:"pinned"`
	Archived      bool     `json:"archived"`
	AssigneeIDs   []string `json:"assigneeIds"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
}

type noteRequest struct {
	Title       string   `json:"title"`
	Content     string   `json:"content"`
	Drawing     string   `json:"drawing"`
	Pinned      bool     `json:"pinned"`
	Archived    bool     `json:"archived"`
	AssigneeIDs []string `json:"assigneeIds"`
}

func (h *FamilyBoardHandler) ListNotes(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	rows, err := h.db.Query(`SELECT n.id, n.title, n.content, n.drawing, n.created_by,
		COALESCE(m.name, ''), n.pinned, n.archived, n.created_at, n.updated_at
		FROM family_notes n LEFT JOIN family_members m ON m.id = n.created_by
		WHERE n.family_id = ? ORDER BY n.pinned DESC, n.updated_at DESC`, user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list notes")
		return
	}
	defer rows.Close()
	notes := []FamilyNote{}
	for rows.Next() {
		var note FamilyNote
		if err := rows.Scan(&note.ID, &note.Title, &note.Content, &note.Drawing, &note.CreatedBy, &note.CreatedByName, &note.Pinned, &note.Archived, &note.CreatedAt, &note.UpdatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to read notes")
			return
		}
		notes = append(notes, note)
	}
	rows.Close()
	// DB uses one SQLite connection. Close the list cursor before querying
	// assignees or a populated notes response will wait on itself forever.
	for i := range notes {
		notes[i].AssigneeIDs = h.noteAssignees(notes[i].ID)
	}
	writeJSON(w, http.StatusOK, notes)
}

func (h *FamilyBoardHandler) noteAssignees(noteID string) []string {
	rows, err := h.db.Query(`SELECT member_id FROM family_note_assignees WHERE note_id = ? ORDER BY member_id`, noteID)
	if err != nil {
		return []string{}
	}
	defer rows.Close()
	result := []string{}
	for rows.Next() {
		var id string
		if rows.Scan(&id) == nil {
			result = append(result, id)
		}
	}
	return result
}

func validateNote(req noteRequest) error {
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" || len(req.Title) > 160 || len(req.Content) > 20000 || len(req.Drawing) > maxDrawingBytes {
		return sql.ErrNoRows
	}
	if req.Drawing != "" && !json.Valid([]byte(req.Drawing)) {
		return sql.ErrNoRows
	}
	return nil
}

func (h *FamilyBoardHandler) CreateNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req noteRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil || validateNote(req) != nil {
		writeError(w, http.StatusBadRequest, "invalid note")
		return
	}
	id := uuid.NewString()
	if _, err := h.db.Exec(`INSERT INTO family_notes
		(id, family_id, title, content, drawing, created_by, pinned, archived)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, user.FamilyID, strings.TrimSpace(req.Title), req.Content, req.Drawing, user.MemberID, req.Pinned, req.Archived); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create note")
		return
	}
	h.replaceAssignees(id, user.FamilyID, req.AssigneeIDs)
	h.hub.Broadcast("notes_updated", map[string]string{"familyId": user.FamilyID})
	w.Header().Set("Location", "/api/notes/"+id)
	h.writeNote(w, id, user.FamilyID, http.StatusCreated)
}

func (h *FamilyBoardHandler) UpdateNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	id := chi.URLParam(r, "id")
	var req noteRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil || validateNote(req) != nil {
		writeError(w, http.StatusBadRequest, "invalid note")
		return
	}
	result, err := h.db.Exec(`UPDATE family_notes SET title = ?, content = ?, drawing = ?, pinned = ?, archived = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ? AND family_id = ?`, strings.TrimSpace(req.Title), req.Content, req.Drawing, req.Pinned, req.Archived, id, user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update note")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	h.replaceAssignees(id, user.FamilyID, req.AssigneeIDs)
	h.hub.Broadcast("notes_updated", map[string]string{"familyId": user.FamilyID})
	h.writeNote(w, id, user.FamilyID, http.StatusOK)
}

func (h *FamilyBoardHandler) DeleteNote(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	result, err := h.db.Exec(`DELETE FROM family_notes WHERE id = ? AND family_id = ?`, chi.URLParam(r, "id"), user.FamilyID)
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

func (h *FamilyBoardHandler) replaceAssignees(noteID, familyID string, ids []string) {
	h.db.Exec(`DELETE FROM family_note_assignees WHERE note_id = ?`, noteID)
	seen := map[string]bool{}
	for _, id := range ids {
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		h.db.Exec(`INSERT OR IGNORE INTO family_note_assignees(note_id, member_id)
			SELECT ?, id FROM family_members WHERE id = ? AND family_id = ? AND role != 'kiosk'`, noteID, id, familyID)
	}
}

func (h *FamilyBoardHandler) writeNote(w http.ResponseWriter, id, familyID string, status int) {
	var note FamilyNote
	err := h.db.QueryRow(`SELECT n.id, n.title, n.content, n.drawing, n.created_by,
		COALESCE(m.name, ''), n.pinned, n.archived, n.created_at, n.updated_at
		FROM family_notes n LEFT JOIN family_members m ON m.id = n.created_by
		WHERE n.id = ? AND n.family_id = ?`, id, familyID).Scan(
		&note.ID, &note.Title, &note.Content, &note.Drawing, &note.CreatedBy, &note.CreatedByName,
		&note.Pinned, &note.Archived, &note.CreatedAt, &note.UpdatedAt)
	if err != nil {
		writeError(w, http.StatusNotFound, "note not found")
		return
	}
	note.AssigneeIDs = h.noteAssignees(id)
	writeJSON(w, status, note)
}

type Countdown struct {
	ID              string            `json:"id"`
	Title           string            `json:"title"`
	EventDate       string            `json:"eventDate"`
	Category        string            `json:"category"`
	Icon            string            `json:"icon"`
	CalendarEventID string            `json:"calendarEventId,omitempty"`
	DaysAway        int               `json:"daysAway"`
	Automatic       bool              `json:"automatic"`
	Avatars         []CountdownAvatar `json:"avatars,omitempty"`
}

type countdownRequest struct {
	Title           string `json:"title"`
	EventDate       string `json:"eventDate"`
	Category        string `json:"category"`
	Icon            string `json:"icon"`
	CalendarEventID string `json:"calendarEventId"`
}

type countdownResponse struct {
	Countdowns     []Countdown `json:"countdowns"`
	EnabledHoliday []string    `json:"enabledHolidays"`
}

func dateOnly(value string, loc *time.Location) (time.Time, error) {
	return time.ParseInLocation("2006-01-02", value, loc)
}

func nextMonthDay(raw string, now time.Time, loc *time.Location) (time.Time, bool) {
	parts := strings.Split(raw, "-")
	if len(parts) == 3 {
		parts = parts[1:]
	}
	if len(parts) != 2 {
		return time.Time{}, false
	}
	parsed, err := time.ParseInLocation("01-02", strings.Join(parts, "-"), loc)
	if err != nil {
		return time.Time{}, false
	}
	date := time.Date(now.Year(), parsed.Month(), parsed.Day(), 0, 0, 0, 0, loc)
	if date.Before(now) {
		date = date.AddDate(1, 0, 0)
	}
	return date, true
}

func daysBetween(now, event time.Time) int {
	// Compare civil dates in UTC so a daylight-saving transition cannot turn a
	// one-day countdown into 23 hours and truncate it to zero.
	n := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	e := time.Date(event.Year(), event.Month(), event.Day(), 0, 0, 0, 0, time.UTC)
	return int(e.Sub(n).Hours() / 24)
}

func (h *FamilyBoardHandler) ListCountdowns(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	now := time.Now().In(h.loc)
	result := []Countdown{}
	rows, err := h.db.Query(`SELECT id, title, event_date, category, icon, calendar_event_id
		FROM family_countdowns WHERE family_id = ? AND event_date >= ? ORDER BY event_date`, user.FamilyID, now.Format("2006-01-02"))
	if err == nil {
		for rows.Next() {
			var c Countdown
			if rows.Scan(&c.ID, &c.Title, &c.EventDate, &c.Category, &c.Icon, &c.CalendarEventID) == nil {
				if date, parseErr := dateOnly(c.EventDate, h.loc); parseErr == nil {
					c.DaysAway = daysBetween(now, date)
					result = append(result, c)
				}
			}
		}
		rows.Close()
	}
	memberRows, err := h.db.Query(`SELECT id, name, birthday FROM family_members
		WHERE family_id = ? AND role != 'kiosk' AND COALESCE(birthday, '') != ''`, user.FamilyID)
	if err == nil {
		for memberRows.Next() {
			var id, name, birthday string
			if memberRows.Scan(&id, &name, &birthday) == nil {
				if date, ok := nextMonthDay(birthday, time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, h.loc), h.loc); ok {
					age := date.Year() - date.Year()
					if len(birthday) >= 10 {
						if born, e := dateOnly(birthday[:10], h.loc); e == nil {
							age = date.Year() - born.Year()
						}
					}
					title := name + "'s birthday"
					if age > 0 {
						title = name + " turns " + itoa(age)
					}
					result = append(result, Countdown{ID: "birthday:" + id, Title: title, EventDate: date.Format("2006-01-02"), Category: "birthday", Icon: "🎂", DaysAway: daysBetween(now, date), Automatic: true})
				}
			}
		}
		memberRows.Close()
	}
	if auth.HasPermission(user, "calendar.view") {
		result = h.appendCalendarCountdowns(result, now)
	}
	enabled := h.enabledHolidays(user.FamilyID)
	for _, key := range enabled {
		if holiday, ok := holidayCountdown(key, now, h.loc); ok {
			result = append(result, holiday)
		}
	}
	sort.SliceStable(result, func(i, j int) bool {
		if result[i].EventDate == result[j].EventDate {
			return result[i].Title < result[j].Title
		}
		return result[i].EventDate < result[j].EventDate
	})
	h.attachCountdownAvatars(user.FamilyID, result)
	writeJSON(w, http.StatusOK, countdownResponse{Countdowns: result, EnabledHoliday: enabled})
}

var (
	calendarMilestone = regexp.MustCompile(`(?i)\b(birthday|anniversary)\b`)
	milestoneYear     = regexp.MustCompile(`\s*\(([0-9]{4})\)`)
	milestoneOrdinal  = regexp.MustCompile(`(?i)\b[0-9]+(?:st|nd|rd|th)\s+$`)
)

func (h *FamilyBoardHandler) appendCalendarCountdowns(result []Countdown, now time.Time) []Countdown {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, h.loc)
	end := today.AddDate(1, 0, 0)
	events, err := h.calendar.GetEvents(today, end)
	if err != nil {
		return result
	}

	linked := make(map[string]bool)
	for _, item := range result {
		if item.CalendarEventID != "" {
			linked[item.CalendarEventID] = true
		}
	}
	for _, event := range events {
		if linked[event.ID] {
			continue
		}
		start, err := time.Parse(time.RFC3339, event.StartAt)
		if err != nil {
			continue
		}
		// The calendar service has already normalized all-day events to the
		// household's civil date. Timed events must use that timezone too.
		start = start.In(h.loc)
		if start.Before(today) || !start.Before(end) {
			continue
		}
		title, category, icon := calendarMilestoneTitle(event.Title, start.Year())
		if category == "" {
			continue
		}
		result = append(result, Countdown{
			ID: "calendar:" + event.ID, CalendarEventID: event.ID,
			Title: title, Category: category, Icon: icon,
			EventDate: start.Format("2006-01-02"), DaysAway: daysBetween(today, start), Automatic: true,
		})
	}
	return result
}

func calendarMilestoneTitle(title string, eventYear int) (string, string, string) {
	title = strings.TrimSpace(title)
	match := calendarMilestone.FindStringIndex(title)
	if match == nil {
		return "", "", ""
	}
	category := strings.ToLower(title[match[0]:match[1]])
	label, icon := "Birthday", "🎂"
	if category == "anniversary" {
		label, icon = "Anniversary", "💍"
	}
	year := milestoneYear.FindStringSubmatchIndex(title)
	if year == nil {
		return title, category, icon
	}
	start, err := time.Parse("2006", title[year[2]:year[3]])
	if err != nil || start.Year() <= 0 || start.Year() >= eventYear {
		return title, category, icon
	}

	title = strings.TrimSpace(title[:year[0]] + title[year[1]:])
	match = calendarMilestone.FindStringIndex(title)
	prefix := milestoneOrdinal.ReplaceAllString(title[:match[0]], "")
	title = prefix + ordinal(eventYear-start.Year()) + " " + label + title[match[1]:]
	if !strings.HasSuffix(title, "!") && !strings.HasSuffix(title, "?") && !strings.HasSuffix(title, ".") {
		title += "!"
	}
	return title, category, icon
}

func ordinal(value int) string {
	suffix := "th"
	if value%100 < 11 || value%100 > 13 {
		switch value % 10 {
		case 1:
			suffix = "st"
		case 2:
			suffix = "nd"
		case 3:
			suffix = "rd"
		}
	}
	return itoa(value) + suffix
}

func itoa(value int) string {
	if value == 0 {
		return "0"
	}
	buf := [20]byte{}
	i := len(buf)
	for value > 0 {
		i--
		buf[i] = byte('0' + value%10)
		value /= 10
	}
	return string(buf[i:])
}

func holidayCountdown(key string, now time.Time, loc *time.Location) (Countdown, bool) {
	year := now.Year()
	var month time.Month
	var day int
	var title, icon string
	switch key {
	case "new-year":
		month, day, title, icon = time.January, 1, "New Year's Day", "🎉"
	case "july-fourth":
		month, day, title, icon = time.July, 4, "Independence Day", "🎆"
	case "halloween":
		month, day, title, icon = time.October, 31, "Halloween", "🎃"
	case "christmas":
		month, day, title, icon = time.December, 25, "Christmas", "🎄"
	case "thanksgiving":
		month, title, icon = time.November, "Thanksgiving", "🦃"
		first := time.Date(year, month, 1, 0, 0, 0, 0, loc)
		day = 1 + (int(time.Thursday)-int(first.Weekday())+7)%7 + 21
	default:
		return Countdown{}, false
	}
	date := time.Date(year, month, day, 0, 0, 0, 0, loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	if date.Before(today) {
		year++
		if key == "thanksgiving" {
			first := time.Date(year, month, 1, 0, 0, 0, 0, loc)
			day = 1 + (int(time.Thursday)-int(first.Weekday())+7)%7 + 21
		}
		date = time.Date(year, month, day, 0, 0, 0, 0, loc)
	}
	return Countdown{ID: "holiday:" + key, Title: title, EventDate: date.Format("2006-01-02"), Category: "holiday", Icon: icon, DaysAway: daysBetween(now, date), Automatic: true}, true
}

func (h *FamilyBoardHandler) enabledHolidays(familyID string) []string {
	var raw string
	if h.db.QueryRow(`SELECT enabled_holidays FROM countdown_preferences WHERE family_id = ?`, familyID).Scan(&raw) != nil {
		return []string{}
	}
	result := []string{}
	if json.Unmarshal([]byte(raw), &result) != nil {
		return []string{}
	}
	return result
}

func validCountdown(req countdownRequest, loc *time.Location) bool {
	if strings.TrimSpace(req.Title) == "" || len(req.Title) > 160 {
		return false
	}
	if _, err := dateOnly(req.EventDate, loc); err != nil {
		return false
	}
	switch req.Category {
	case "event", "birthday", "anniversary", "holiday", "calendar", "custom":
		return true
	}
	return false
}

func (h *FamilyBoardHandler) CreateCountdown(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req countdownRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil || !validCountdown(req, h.loc) {
		writeError(w, http.StatusBadRequest, "invalid countdown")
		return
	}
	id := uuid.NewString()
	_, err := h.db.Exec(`INSERT INTO family_countdowns(id, family_id, title, event_date, category, icon, calendar_event_id, created_by)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, id, user.FamilyID, strings.TrimSpace(req.Title), req.EventDate, req.Category, req.Icon, req.CalendarEventID, user.MemberID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create countdown")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (h *FamilyBoardHandler) UpdateCountdown(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req countdownRequest
	if json.NewDecoder(r.Body).Decode(&req) != nil || !validCountdown(req, h.loc) {
		writeError(w, http.StatusBadRequest, "invalid countdown")
		return
	}
	result, err := h.db.Exec(`UPDATE family_countdowns SET title=?, event_date=?, category=?, icon=?, calendar_event_id=?, updated_at=CURRENT_TIMESTAMP
		WHERE id=? AND family_id=?`, strings.TrimSpace(req.Title), req.EventDate, req.Category, req.Icon, req.CalendarEventID, chi.URLParam(r, "id"), user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update countdown")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "countdown not found")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]bool{"updated": true})
}

func (h *FamilyBoardHandler) DeleteCountdown(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	result, err := h.db.Exec(`DELETE FROM family_countdowns WHERE id=? AND family_id=?`, chi.URLParam(r, "id"), user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to delete countdown")
		return
	}
	if count, _ := result.RowsAffected(); count == 0 {
		writeError(w, http.StatusNotFound, "countdown not found")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (h *FamilyBoardHandler) UpdateHolidayPreferences(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req struct {
		Enabled []string `json:"enabled"`
	}
	if json.NewDecoder(r.Body).Decode(&req) != nil {
		writeError(w, http.StatusBadRequest, "invalid preferences")
		return
	}
	allowed := map[string]bool{"new-year": true, "july-fourth": true, "halloween": true, "thanksgiving": true, "christmas": true}
	clean := []string{}
	seen := map[string]bool{}
	for _, key := range req.Enabled {
		if allowed[key] && !seen[key] {
			clean = append(clean, key)
			seen[key] = true
		}
	}
	raw, _ := json.Marshal(clean)
	_, err := h.db.Exec(`INSERT INTO countdown_preferences(family_id, enabled_holidays, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(family_id) DO UPDATE SET enabled_holidays=excluded.enabled_holidays, updated_at=CURRENT_TIMESTAMP`, user.FamilyID, string(raw))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to save preferences")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]any{"enabled": clean})
}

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
			timer.RemainingSeconds = max(0, int(endsAt.Sub(now).Seconds()))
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
	if json.NewDecoder(r.Body).Decode(&req) != nil || strings.TrimSpace(req.Title) == "" || len(req.Title) > 80 || req.DurationSeconds < 1 || req.DurationSeconds > 7*24*60*60 {
		writeError(w, http.StatusBadRequest, "invalid timer")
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
	if json.NewDecoder(r.Body).Decode(&req) != nil || (req.Action != "pause" && req.Action != "resume" && req.Action != "restart") {
		writeError(w, http.StatusBadRequest, "invalid timer action")
		return
	}
	var endsRaw, status string
	var paused int
	if err := h.db.QueryRow(`SELECT ends_at, paused_remaining, status FROM family_timers WHERE id = ? AND family_id = ?`, id, user.FamilyID).Scan(&endsRaw, &paused, &status); err != nil {
		writeError(w, http.StatusNotFound, "timer not found")
		return
	}
	now := time.Now().UTC()
	switch req.Action {
	case "pause":
		if status == "running" {
			if endsAt, err := time.Parse(time.RFC3339Nano, endsRaw); err == nil {
				paused = max(0, int(endsAt.Sub(now).Seconds()))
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
	_, err := h.db.Exec(`UPDATE family_timers SET ends_at = ?, paused_remaining = ?, status = ?, updated_at = CURRENT_TIMESTAMP
		WHERE id = ? AND family_id = ?`, endsRaw, paused, status, id, user.FamilyID)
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
