package api

import (
	"context"
	"database/sql"
	"errors"
	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/caldav"
	"net/http"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type CalendarHandler struct {
	svc      *service.CalendarService
	hub      *Hub
	location *time.Location
}

func NewCalendarHandler(svc *service.CalendarService, hub *Hub, location *time.Location) *CalendarHandler {
	if location == nil {
		location = time.UTC
	}
	return &CalendarHandler{svc: svc, hub: hub, location: location}
}

func (h *CalendarHandler) ListSources(w http.ResponseWriter, r *http.Request) {
	sources, err := h.svc.ListSources()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sources")
		return
	}
	if sources == nil {
		sources = []service.CalendarSource{}
	}
	if user := auth.UserFromContext(r.Context()); user == nil || !auth.HasPermission(user, "calendar.edit") {
		// A private calendar link is as good as a password.
		for i := range sources {
			sources[i].URL, sources[i].Username = "", ""
		}
	}
	writeJSON(w, http.StatusOK, sources)
}

func (h *CalendarHandler) CreateSource(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name         string `json:"name"`
		Type         string `json:"type"`
		URL          string `json:"url"`
		CalendarName string `json:"calendarName"`
		Username     string `json:"username"`
		Password     string `json:"password"`
		Color        string `json:"color"`
		SyncInterval int    `json:"syncInterval"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Type == service.LocalCalendar {
		req.URL, req.Username, req.Password = "", "", ""
	}
	if req.Name == "" || (req.URL == "" && req.Type != service.LocalCalendar) || req.Color == "" {
		writeError(w, http.StatusBadRequest, "name, url, and color are required")
		return
	}
	if err := cleanSource(&req.Name, &req.URL, &req.Color); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.Type != service.LocalCalendar && req.Type != "caldav" && req.Type != "ics_url" && req.Type != "google_calendar" {
		writeError(w, http.StatusBadRequest, "choose what kind of calendar this is")
		return
	}

	src, err := h.svc.CreateSource(req.Name, req.Type, req.URL, req.CalendarName, req.Username, req.Password, req.Color, req.SyncInterval)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create source")
		return
	}

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		count, err := h.svc.SyncSource(ctx, src.ID)
		if err != nil {
			logs.Warnf("initial sync for source %s failed: %v", src.ID, err)
			h.hub.Broadcast("calendar_sync_error", map[string]string{"sourceId": src.ID, "error": service.SyncProblem(err)})
			return
		}
		h.hub.Broadcast("calendar_synced", map[string]any{"sourceId": src.ID, "eventCount": count})
	}()

	writeJSON(w, http.StatusCreated, src)
}

func (h *CalendarHandler) UpdateSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req struct {
		Name         *string `json:"name"`
		Type         *string `json:"type"`
		URL          *string `json:"url"`
		CalendarName *string `json:"calendarName"`
		Username     *string `json:"username"`
		Password     *string `json:"password"`
		Color        *string `json:"color"`
		Active       *bool   `json:"active"`
		SyncInterval *int    `json:"syncInterval"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := cleanSource(req.Name, req.URL, req.Color); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := h.svc.UpdateSource(id, req.Name, req.Type, req.URL, req.CalendarName, req.Username, req.Password, req.Color, req.Active, req.SyncInterval); err != nil {
		writeSourceError(w, "save", err)
		return
	}
	h.hub.Broadcast("calendar_synced", map[string]string{"status": "source_updated"})
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

func (h *CalendarHandler) ListRemoteCalendars(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	calendars, err := h.svc.ListRemoteCalendars(r.Context(), id)
	if err != nil {
		logs.Warnf("list remote calendars: %v", err)
		writeError(w, http.StatusBadGateway, "could not read the calendars in this account. Check its address and sign-in in Settings")
		return
	}
	if calendars == nil {
		calendars = []service.RemoteCalendar{}
	}
	writeJSON(w, http.StatusOK, calendars)
}

func (h *CalendarHandler) DeleteSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := h.svc.DeleteSource(id); err != nil {
		writeSourceError(w, "remove", err)
		return
	}
	h.hub.Broadcast("calendar_synced", map[string]string{"status": "source_deleted"})
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (h *CalendarHandler) SyncSource(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")

	sourceName := h.svc.GetSourceName(id)

	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		defer cancel()
		count, err := h.svc.SyncSource(ctx, id)
		result := service.SyncResult{SourceID: id, SourceName: sourceName, EventCount: count}
		if err != nil {
			logs.Warnf("sync %s: %v", sourceName, err)
			result.Error = service.SyncProblem(err)
		}
		h.hub.Broadcast("calendar_synced", map[string]any{"status": "complete", "results": []service.SyncResult{result}})
	}()
	writeJSON(w, http.StatusOK, map[string]string{"status": "sync_started"})
}

// maxEventRange keeps one request from spelling out decades of repeats.
const maxEventRange = 2 * 366 * 24 * time.Hour

func (h *CalendarHandler) GetEvents(w http.ResponseWriter, r *http.Request) {
	startStr := r.URL.Query().Get("start")
	endStr := r.URL.Query().Get("end")

	var start, end time.Time
	var err error

	if startStr != "" {
		start, err = time.Parse(time.RFC3339, startStr)
		if err != nil {
			start, err = time.ParseInLocation(time.DateOnly, startStr, h.location)
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid start date")
			return
		}
	} else {
		start = time.Now().Truncate(24 * time.Hour)
	}

	if endStr != "" {
		end, err = time.Parse(time.RFC3339, endStr)
		if err != nil {
			end, err = time.ParseInLocation(time.DateOnly, endStr, h.location)
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid end date")
			return
		}
	} else {
		end = start.Add(24 * time.Hour)
	}

	if end.Sub(start).Abs() > maxEventRange {
		writeError(w, http.StatusBadRequest, "ask for at most two years at a time")
		return
	}
	events, err := h.svc.GetEvents(start, end)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to get events")
		return
	}
	if events == nil {
		events = []service.CalendarEvent{}
	}
	writeJSON(w, http.StatusOK, events)
}

func (h *CalendarHandler) CreateEvent(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SourceID     string `json:"sourceId"`
		CalendarName string `json:"calendarName"`
		Title        string `json:"title"`
		Description  string `json:"description"`
		Location     string `json:"location"`
		StartAt      string `json:"startAt"`
		EndAt        string `json:"endAt"`
		AllDay       bool   `json:"allDay"`
		Repeat       string `json:"repeat"`
		RepeatUntil  string `json:"repeatUntil"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.SourceID = strings.TrimSpace(req.SourceID)
	req.Title = strings.TrimSpace(req.Title)
	if req.SourceID == "" || req.Title == "" || req.StartAt == "" {
		writeError(w, http.StatusBadRequest, "sourceId, title, and startAt are required")
		return
	}

	if err := checkEventText(&req.Title, &req.Description, &req.Location); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	until, err := h.lastDay(req.RepeatUntil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	start, err := timeInput(req.StartAt, h.location)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	var end time.Time
	if req.EndAt != "" {
		end, err = timeInput(req.EndAt, h.location)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	} else if req.AllDay {
		end = start.Add(24 * time.Hour)
	} else {
		end = start.Add(1 * time.Hour)
	}

	if !end.After(start) {
		writeError(w, http.StatusBadRequest, "the event must end after it starts")
		return
	}
	if err := checkEventLength(start, end); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ev, err := h.svc.CreateEvent(r.Context(), req.SourceID, strings.TrimSpace(req.CalendarName), req.Title, req.Description, strings.TrimSpace(req.Location), start, end, req.AllDay, req.Repeat, until)
	if err != nil {
		writeError(w, http.StatusBadRequest, "could not add this event: "+err.Error())
		return
	}
	h.hub.Broadcast("calendar_synced", map[string]string{"status": "event_created"})
	writeJSON(w, http.StatusCreated, ev)
}

func (h *CalendarHandler) UpdateEvent(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var req struct {
		Title       *string `json:"title"`
		Description *string `json:"description"`
		Location    *string `json:"location"`
		StartAt     *string `json:"startAt"`
		EndAt       *string `json:"endAt"`
		AllDay      *bool   `json:"allDay"`
		// ShownStart is when the repeat that was opened starts, before the change.
		ShownStart  *time.Time `json:"shownStart"`
		Repeat      *string    `json:"repeat"`
		RepeatUntil string     `json:"repeatUntil"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}

	if err := checkEventText(req.Title, req.Description, req.Location); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	until, err := h.lastDay(req.RepeatUntil)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	var startAt, endAt *time.Time
	if req.StartAt != nil {
		t, err := timeInput(*req.StartAt, h.location)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		startAt = &t
	}
	if req.EndAt != nil {
		t, err := timeInput(*req.EndAt, h.location)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		endAt = &t
	}

	if startAt != nil && endAt != nil {
		if err := checkEventLength(*startAt, *endAt); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	if r.URL.Query().Get("repeats") == "one" {
		repeat, err := openedRepeat(r)
		if err != nil || req.Title == nil || startAt == nil || endAt == nil || endAt.Before(*startAt) {
			writeError(w, http.StatusBadRequest, "a title and times are needed to change one repeat")
			return
		}
		ev, err := h.svc.ChangeRepeat(r.Context(), id, repeat, *req.Title, valueOf(req.Description), valueOf(req.Location), *startAt, *endAt, req.AllDay != nil && *req.AllDay)
		if err != nil {
			writeCalendarError(w, "save", err)
			return
		}
		h.hub.Broadcast("calendar_synced", map[string]string{"status": "event_updated"})
		writeJSON(w, http.StatusOK, ev)
		return
	}

	ev, err := h.svc.UpdateEvent(r.Context(), id, service.EventChange{
		Title: req.Title, Description: req.Description, Location: req.Location,
		Start: startAt, End: endAt, AllDay: req.AllDay, ShownStart: req.ShownStart, Repeat: req.Repeat, Until: until,
	})
	if err != nil {
		writeCalendarError(w, "save", err)
		return
	}
	h.hub.Broadcast("calendar_synced", map[string]string{"status": "event_updated"})
	writeJSON(w, http.StatusOK, ev)
}

func (h *CalendarHandler) DeleteEvent(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	remove := func() error { return h.svc.DeleteEvent(r.Context(), id) }
	if repeats := r.URL.Query().Get("repeats"); repeats == "one" || repeats == "following" {
		repeat, err := openedRepeat(r)
		if err != nil {
			writeError(w, http.StatusBadRequest, "which repeat?")
			return
		}
		remove = func() error { return h.svc.SkipRepeat(r.Context(), id, repeat) }
		if repeats == "following" {
			remove = func() error { return h.svc.EndRepeats(r.Context(), id, repeat) }
		}
	}
	if err := remove(); err != nil {
		writeCalendarError(w, "delete", err)
		return
	}
	h.hub.Broadcast("calendar_synced", map[string]string{"status": "event_deleted"})
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// lastDay reads the last day of a repeat, which may be left out.
func (h *CalendarHandler) lastDay(value string) (time.Time, error) {
	if value == "" {
		return time.Time{}, nil
	}
	day, err := time.ParseInLocation(time.DateOnly, value, h.location)
	if err != nil {
		return day, errors.New("the last day is not a valid date")
	}
	return day, nil
}

func writeCalendarError(w http.ResponseWriter, action string, err error) {
	var bad service.BadEvent
	switch {
	case errors.As(err, &bad):
		writeError(w, http.StatusBadRequest, bad.Error())
	case errors.Is(err, sql.ErrNoRows), errors.Is(err, caldav.ErrEventNotFound):
		writeError(w, http.StatusNotFound, caldav.ErrEventNotFound.Error())
	case errors.Is(err, service.ErrReadOnlyCalendar), errors.Is(err, service.ErrRepeatingEventTime), errors.Is(err, service.ErrNotRepeating),
		errors.Is(err, service.ErrRepeatGone), errors.Is(err, service.ErrRepeatElsewhere):
		writeError(w, http.StatusConflict, err.Error())
	default:
		logs.Warnf("%s calendar event: %v", action, err)
		writeError(w, http.StatusBadGateway, "could not "+action+" this in your calendar, so nothing changed")
	}
}

func (h *CalendarHandler) SyncNow(w http.ResponseWriter, r *http.Request) {
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		defer cancel()
		results := h.svc.SyncAllSources(ctx)
		h.hub.Broadcast("calendar_synced", map[string]any{"status": "complete", "results": results})
	}()
	writeJSON(w, http.StatusOK, map[string]string{"status": "sync_started"})
}

// openedRepeat is the repeat in an event's address: the calendar lists a series
// as /events/<id>/<start of the repeat>.
func openedRepeat(r *http.Request) (time.Time, error) {
	return time.Parse("20060102T150405Z", chi.URLParam(r, "repeat"))
}

func valueOf(text *string) string {
	if text == nil {
		return ""
	}
	return *text
}

func writeSourceError(w http.ResponseWriter, action string, err error) {
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, http.StatusNotFound, "this calendar no longer exists")
		return
	}
	if errors.Is(err, service.ErrKeyNeeded) {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	logs.Warnf("%s calendar: %v", action, err)
	writeError(w, http.StatusInternalServerError, "could not "+action+" this calendar")
}
