package api

import (
	"cmp"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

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
	BannerURL       string            `json:"bannerUrl,omitempty"`
	// Calendars are the ones that have this day, for those who may see calendars.
	Calendars []CountdownCalendar `json:"calendars,omitempty"`
	// people are who the title names, as far as Settings knows them.
	people []int
}

type CountdownCalendar struct {
	Name  string `json:"name"`
	Color string `json:"color"`
}

type countdownRequest struct {
	Title           string `json:"title"`
	EventDate       string `json:"eventDate"`
	Category        string `json:"category"`
	Icon            string `json:"icon"`
	CalendarEventID string `json:"calendarEventId"`
}

type countdownResponse struct {
	Countdowns     []Countdown       `json:"countdowns"`
	EnabledHoliday []string          `json:"enabledHolidays"`
	HolidayOptions []holidayOption   `json:"holidayOptions"`
	HolidayPhotos  map[string]string `json:"holidayPhotos,omitempty"`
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
	if err != nil {
		logs.Warnf("list countdowns: %v", err)
		writeError(w, http.StatusInternalServerError, "could not load countdowns")
		return
	}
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
	memberRows, err := h.db.Query(`SELECT id, name, birthday FROM family_members
		WHERE family_id = ? AND role != 'kiosk' AND COALESCE(birthday, '') != ''`, user.FamilyID)
	if err == nil {
		for memberRows.Next() {
			var id, name, birthday string
			if memberRows.Scan(&id, &name, &birthday) == nil {
				if date, ok := nextMonthDay(birthday, time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, h.loc), h.loc); ok {
					age := 0
					if len(birthday) >= 10 {
						if born, e := dateOnly(birthday[:10], h.loc); e == nil {
							age = date.Year() - born.Year()
						}
					}
					title := name + "'s birthday"
					if age > 0 {
						title = name + " turns " + strconv.Itoa(age)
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
	photos, err := h.holidayPhotos(user.FamilyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load holiday photos")
		return
	}
	enabled := h.enabledHolidays(user.FamilyID)
	for _, key := range enabled {
		if holiday, ok := holidayCountdown(key, now, h.loc); ok {
			holiday.BannerURL = photos[key]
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
	result = mergeCountdowns(result)
	writeJSON(w, http.StatusOK, countdownResponse{Countdowns: result, EnabledHoliday: enabled, HolidayOptions: holidayOptions(), HolidayPhotos: photos})
}

var (
	calendarMilestone = regexp.MustCompile(`(?i)\b(birthday|anniversary)\b`)
	milestoneYear     = regexp.MustCompile(`\s*\(([0-9]{4})\)`)
	milestoneOrdinal  = regexp.MustCompile(`(?i)\b[0-9]+(?:st|nd|rd|th)\s+$`)
)

func (h *FamilyBoardHandler) appendCalendarCountdowns(result []Countdown, now time.Time) []Countdown {
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, h.loc)
	end := today.AddDate(1, 0, 0)
	events, err := h.calendar.EventsNamed(today, end, func(title string) bool {
		_, category, _ := calendarMilestoneTitle(title, today.Year())
		return category != ""
	})
	if err != nil {
		return result
	}

	linked := make(map[string]bool)
	for i, item := range result {
		if item.CalendarEventID == "" {
			continue
		}
		linked[item.CalendarEventID] = true
		var calendar CountdownCalendar
		if h.db.QueryRow(`SELECT COALESCE(NULLIF(e.calendar_name, ''), NULLIF(cs.calendar_name, ''), cs.name), COALESCE(NULLIF(e.calendar_color, ''), cs.color)
			FROM calendar_events e JOIN calendar_sources cs ON cs.id = e.source_id WHERE e.id = ?`, item.CalendarEventID).Scan(&calendar.Name, &calendar.Color) == nil {
			result[i].Calendars = []CountdownCalendar{calendar}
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
			Calendars: []CountdownCalendar{{Name: cmp.Or(event.SourceCalendarName, event.SourceName), Color: cmp.Or(event.SourceCalendarColor, event.SourceColor)}},
		})
	}
	return result
}

// mergeCountdowns shows one person's day once. The same birthday is often in
// Settings and in several calendars, each with its own words.
func mergeCountdowns(items []Countdown) []Countdown {
	// What someone wrote themselves comes first, then the family's own birthdays.
	rank := func(item Countdown) int {
		switch {
		case !item.Automatic:
			return 0
		case item.CalendarEventID == "":
			return 1
		case strings.ContainsAny(item.Title, "0123456789"): // knows the age
			return 2
		}
		return 3
	}
	merged := []Countdown{}
	for _, item := range items {
		same := slices.IndexFunc(merged, func(other Countdown) bool { return sameMilestone(item, other) })
		if same < 0 {
			merged = append(merged, item)
			continue
		}
		kept, other := merged[same], item
		if rank(other) < rank(kept) {
			kept, other = other, kept
		}
		for _, calendar := range other.Calendars {
			if !slices.Contains(kept.Calendars, calendar) {
				kept.Calendars = append(slices.Clip(kept.Calendars), calendar)
			}
		}
		if len(kept.Avatars) == 0 {
			kept.Avatars = other.Avatars
		}
		merged[same] = kept
	}
	return merged
}

func sameMilestone(a, b Countdown) bool {
	if a.EventDate != b.EventDate || a.Category != b.Category || a.Category != "birthday" && a.Category != "anniversary" {
		return false
	}
	// Two that someone wrote themselves are two on purpose.
	if !a.Automatic && !b.Automatic {
		return false
	}
	if len(a.people) > 0 && len(b.people) > 0 {
		return slices.Equal(a.people, b.people)
	}
	x, y := milestoneNames(a.Title), milestoneNames(b.Title)
	if len(x) > len(y) {
		x, y = y, x
	}
	// "Mia" and "Mia Smith" are one person. "Emma Smith" and "Emma Jones" are not.
	return len(x) > 0 && !slices.ContainsFunc(x, func(word string) bool { return !slices.Contains(y, word) })
}

// milestoneNames leaves only the words that say whose day it is.
func milestoneNames(title string) []string {
	names := []string{}
	for _, word := range nameWords(title) {
		switch word {
		case "s", "birthday", "anniversary", "happy", "turns", "is", "the", "of", "and", "bday":
			continue
		}
		if word[0] >= '0' && word[0] <= '9' {
			continue
		}
		names = append(names, word)
	}
	return names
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
	return strconv.Itoa(value) + suffix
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

func (h *FamilyBoardHandler) checkCountdown(req *countdownRequest) error {
	if err := firstError(cleanTitle(&req.Title, "a title"), checkIcon(req.Icon)); err != nil {
		return err
	}
	if _, err := dayInput(req.EventDate, h.loc); err != nil {
		return errors.New("choose a valid date")
	}
	if req.EventDate < time.Now().In(h.loc).Format(time.DateOnly) {
		return errors.New("choose today or a later date")
	}
	switch req.Category {
	case "event", "birthday", "anniversary", "holiday", "calendar", "custom":
		return nil
	}
	return errors.New("choose what kind of day this is")
}

func (h *FamilyBoardHandler) CreateCountdown(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	var req countdownRequest
	if !readChecked(w, r, &req, func() error { return h.checkCountdown(&req) }) {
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
	if !readChecked(w, r, &req, func() error { return h.checkCountdown(&req) }) {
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
	if readJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid preferences")
		return
	}
	clean := []string{}
	seen := map[string]bool{}
	for _, key := range req.Enabled {
		if _, exists := holidayDefinitionFor(key); !exists {
			writeError(w, http.StatusBadRequest, "unknown holiday")
			return
		}
		if !seen[key] {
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

func (h *FamilyBoardHandler) holidayPhotos(familyID string) (map[string]string, error) {
	rows, err := h.db.Query(`SELECT holiday_id, photo_url FROM countdown_holiday_photos WHERE family_id = ?`, familyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := map[string]string{}
	for rows.Next() {
		var holiday, url string
		if err := rows.Scan(&holiday, &url); err != nil {
			return nil, err
		}
		result[holiday] = url
	}
	return result, rows.Err()
}

func (h *FamilyBoardHandler) UpdateHolidayPhoto(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	key := chi.URLParam(r, "holidayId")
	if _, ok := holidayDefinitionFor(key); !ok {
		writeError(w, http.StatusNotFound, "holiday not found")
		return
	}
	var request struct {
		PhotoURL *string `json:"photoUrl"`
	}
	if err := readJSON(r, &request); err != nil || request.PhotoURL == nil {
		writeError(w, http.StatusBadRequest, "photoUrl is required")
		return
	}
	url := *request.PhotoURL
	var err error
	if url == "" {
		_, err = h.db.ExecContext(r.Context(), `DELETE FROM countdown_holiday_photos WHERE family_id = ? AND holiday_id = ?`, user.FamilyID, key)
	} else {
		if !countdownPhotoPath.MatchString(url) {
			writeError(w, http.StatusBadRequest, "choose an uploaded photo")
			return
		}
		_, err = h.db.ExecContext(r.Context(), `INSERT INTO countdown_holiday_photos(family_id, holiday_id, photo_url)
			VALUES (?, ?, ?) ON CONFLICT(family_id, holiday_id) DO UPDATE SET photo_url = excluded.photo_url`, user.FamilyID, key, url)
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save holiday photo")
		return
	}
	h.hub.Broadcast("countdowns_updated", map[string]string{"familyId": user.FamilyID})
	writeJSON(w, http.StatusOK, map[string]string{"photoUrl": url})
}
