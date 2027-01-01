package service

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/caldav"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/google/uuid"
)

// LocalCalendar is a calendar kept in this app, for households that have no other.
const LocalCalendar = "local"

type CalendarService struct {
	db       *db.DB
	client   *caldav.CalDAVClient
	location *time.Location

	seriesMu  sync.Mutex // one change to an event at a time
	attemptMu sync.Mutex
	attempts  map[string]time.Time // when each source was last asked

	changedMu sync.Mutex
	changed   map[string]time.Time // when Horizon last changed an event, by changeKey
}

func NewCalendarService(database *db.DB, location *time.Location) *CalendarService {
	if location == nil {
		location = time.UTC
	}
	return &CalendarService{
		db:       database,
		client:   caldav.NewCalDAVClient(location),
		location: location,
		attempts: map[string]time.Time{},
		changed:  map[string]time.Time{},
	}
}

type CalendarSource struct {
	ID              string `json:"id"`
	Name            string `json:"name"`
	Type            string `json:"type"`
	URL             string `json:"url"`
	CalendarName    string `json:"calendarName"`
	Username        string `json:"username"`
	Color           string `json:"color"`
	SyncIntervalMin int    `json:"syncIntervalMin"`
	LastSyncedAt    string `json:"lastSyncedAt"`
	LastError       string `json:"lastError"`
	Active          bool   `json:"active"`
}

type CalendarEvent struct {
	ID                  string `json:"id"`
	SourceID            string `json:"sourceId"`
	ExternalID          string `json:"externalId"`
	Title               string `json:"title"`
	Description         string `json:"description"`
	Location            string `json:"location"`
	StartAt             string `json:"startAt"`
	EndAt               string `json:"endAt"`
	AllDay              bool   `json:"allDay"`
	RecurrenceRule      string `json:"recurrenceRule"`
	AIEnrichment        string `json:"aiEnrichment"`
	SourceColor         string `json:"sourceColor"`
	SourceName          string `json:"sourceName"`
	SourceCalendarName  string `json:"sourceCalendarName"`
	SourceCalendarColor string `json:"sourceCalendarColor"`
	SourceType          string `json:"sourceType"`
	Editable            bool   `json:"editable"`
}

type RemoteCalendar = caldav.RemoteCalendar

func (s *CalendarService) ListSources() ([]CalendarSource, error) {
	rows, err := s.db.Query(`
		SELECT id, name, type, url, calendar_name, username, color, sync_interval_min,
		       COALESCE(last_synced_at, ''), last_error, active
		FROM calendar_sources ORDER BY name
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var sources []CalendarSource
	for rows.Next() {
		var src CalendarSource
		if err := rows.Scan(&src.ID, &src.Name, &src.Type, s.db.Secret(&src.URL), &src.CalendarName, &src.Username,
			&src.Color, &src.SyncIntervalMin, &src.LastSyncedAt, &src.LastError, &src.Active); err != nil {
			return nil, err
		}
		src.Type = displayCalendarSourceType(src.Type, src.URL)
		sources = append(sources, src)
	}
	return sources, nil
}

func (s *CalendarService) CreateSource(name, srcType, url, calendarName, username, password, color string, syncInterval int) (*CalendarSource, error) {
	if syncInterval <= 0 {
		syncInterval = 5
	}
	srcType = storageCalendarSourceType(srcType)
	id := uuid.New().String()
	_, err := s.db.Exec(`
		INSERT INTO calendar_sources (id, name, type, url, calendar_name, username, password_encrypted, color, sync_interval_min)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, id, name, srcType, s.db.Seal(url), calendarName, username, s.db.Seal(password), color, syncInterval)
	if err != nil {
		return nil, err
	}
	return &CalendarSource{
		ID: id, Name: name, Type: srcType, URL: url, CalendarName: calendarName, Username: username,
		Color: color, SyncIntervalMin: syncInterval, Active: true,
	}, nil
}

// UpdateSource changes the fields that are not nil. A calendar kept here stays
// one: turning it into a subscription would strand its events.
func (s *CalendarService) UpdateSource(id string, name, srcType, url, calendarName, username, password, color *string, active *bool, syncInterval *int) error {
	if srcType != nil {
		stored := storageCalendarSourceType(*srcType)
		srcType = &stored
	}
	moved := false
	if url != nil {
		var address, saved string
		if err := s.db.QueryRow(`SELECT url, COALESCE(password_encrypted, '') FROM calendar_sources WHERE id = ?`, id).Scan(s.db.Secret(&address), s.db.Secret(&saved)); err != nil {
			return err
		}
		if password == nil {
			if err := CheckKeptKey(saved, address, *url); err != nil {
				return err
			}
		}
		moved = address != *url
		sealed := s.db.Seal(*url)
		url = &sealed
	}
	// Another address is another calendar, so what the old one had goes.
	if moved {
		if _, err := s.db.Exec(`DELETE FROM calendar_events WHERE source_id = ?1 AND synced_at IS NOT NULL AND EXISTS (
			SELECT 1 FROM calendar_sources WHERE id = ?1 AND type != 'local')`, id); err != nil {
			return err
		}
	}
	if password != nil {
		sealed := s.db.Seal(*password)
		password = &sealed
	}
	return changedOne(s.db.Exec(`UPDATE calendar_sources SET
		name = COALESCE(?1, name),
		type = CASE WHEN type = 'local' OR ?2 = 'local' THEN type ELSE COALESCE(?2, type) END,
		url = COALESCE(?3, url), calendar_name = COALESCE(?4, calendar_name), username = COALESCE(?5, username),
		password_encrypted = COALESCE(?6, password_encrypted), color = COALESCE(?7, color),
		last_error = CASE WHEN ?11 THEN '' ELSE last_error END,
		active = COALESCE(?8, active), sync_interval_min = COALESCE(?9, sync_interval_min) WHERE id = ?10`,
		name, srcType, url, calendarName, username, password, color, active, syncInterval, id, moved))
}

func storageCalendarSourceType(srcType string) string {
	if srcType == "google_calendar" {
		return "ics_url"
	}
	return srcType
}

func displayCalendarSourceType(srcType, url string) string {
	if srcType == "ics_url" && isGoogleCalendarURL(url) {
		return "google_calendar"
	}
	return srcType
}

func isGoogleCalendarURL(raw string) bool {
	url := strings.ToLower(strings.TrimSpace(raw))
	return strings.Contains(url, "calendar.google.com") || strings.Contains(url, "googleusercontent.com/calendar")
}

func (s *CalendarService) DeleteSource(id string) error {
	return changedOne(s.db.Exec(`DELETE FROM calendar_sources WHERE id = ?`, id))
}

// changedOne reports sql.ErrNoRows when the row to change does not exist.
func changedOne(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count > 0 {
		return err
	}
	return sql.ErrNoRows
}

func (s *CalendarService) ListRemoteCalendars(ctx context.Context, sourceID string) ([]RemoteCalendar, error) {
	var src struct {
		Type     string
		URL      string
		Username string
		Password string
	}
	err := s.db.QueryRow(`SELECT type, url, username, password_encrypted FROM calendar_sources WHERE id = ?`, sourceID).
		Scan(&src.Type, s.db.Secret(&src.URL), &src.Username, s.db.Secret(&src.Password))
	if err != nil {
		return nil, err
	}
	if src.Type != "caldav" {
		return nil, fmt.Errorf("selected source is not a CalDAV calendar")
	}
	return s.client.ListCalendars(ctx, src.URL, src.Username, src.Password)
}

func getSourcePassword(database *db.DB, sourceID string) string {
	var password string
	_ = database.QueryRow(`SELECT password_encrypted FROM calendar_sources WHERE id = ?`, sourceID).Scan(database.Secret(&password))
	return password
}

// eventColumns are read into CalendarEvent.columns, in the same order. Only events that came
// from a subscribed link are read-only; ones added here can still be changed.
const eventColumns = `e.id, e.source_id, e.external_id, e.title, e.description, e.location,
	e.start_at, e.end_at, e.all_day, e.recurrence_rule, e.ai_enrichment,
	cs.color, cs.name,
	COALESCE(NULLIF(e.calendar_name, ''), cs.calendar_name),
	COALESCE(NULLIF(e.calendar_color, ''), cs.color),
	cs.type, cs.type != 'ics_url' OR e.synced_at IS NULL`

func (ev *CalendarEvent) columns() []any {
	return []any{&ev.ID, &ev.SourceID, &ev.ExternalID, &ev.Title, &ev.Description,
		&ev.Location, &ev.StartAt, &ev.EndAt, &ev.AllDay, &ev.RecurrenceRule,
		&ev.AIEnrichment, &ev.SourceColor, &ev.SourceName, &ev.SourceCalendarName, &ev.SourceCalendarColor, &ev.SourceType, &ev.Editable}
}

func (s *CalendarService) oneEvent(ctx context.Context, where string, args ...any) (*CalendarEvent, error) {
	var ev CalendarEvent
	err := s.db.QueryRowContext(ctx, `SELECT `+eventColumns+`
		FROM calendar_events e JOIN calendar_sources cs ON cs.id = e.source_id WHERE `+where, args...).Scan(ev.columns()...)
	if err != nil {
		return nil, err
	}
	return &ev, nil
}

// GetEvents reads one-time events by date, with two days to spare for
// timezones. Repeating ones are all read, as any of them can fall in the range.
func (s *CalendarService) GetEvents(start, end time.Time) ([]CalendarEvent, error) {
	return s.EventsNamed(start, end, func(string) bool { return true })
}

// EventsNamed is GetEvents for the titles that match. It leaves the others out
// before spelling out their repeats, which matters over a whole year.
func (s *CalendarService) EventsNamed(start, end time.Time, matches func(title string) bool) ([]CalendarEvent, error) {
	if end.Before(start) {
		start, end = end, start
	}

	rows, err := s.db.Query(`
		SELECT `+eventColumns+`,
		       COALESCE(e.recurrence_id, ''), COALESCE(e.exception_dates, ''),
		       COALESCE(e.recurrence_dates, ''), COALESCE(e.status, ''),
		       COALESCE(e.recurrence_range, '')
		FROM calendar_events e
		JOIN calendar_sources cs ON cs.id = e.source_id
		WHERE cs.active = TRUE AND (
			COALESCE(e.recurrence_rule, '') != '' OR COALESCE(e.recurrence_dates, '') != '' OR COALESCE(e.recurrence_id, '') != ''
			OR (substr(e.start_at, 1, 10) <= ? AND substr(COALESCE(NULLIF(e.end_at, ''), e.start_at), 1, 10) >= ?))
		ORDER BY e.start_at
	`, end.AddDate(0, 0, 2).Format(time.DateOnly), start.AddDate(0, 0, -2).Format(time.DateOnly))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var stored []storedCalendarEvent
	for rows.Next() {
		var ev storedCalendarEvent
		var recID, exDates, rDates, status, recRange string
		if err := rows.Scan(append(ev.columns(), &recID, &exDates, &rDates, &status, &recRange)...); err != nil {
			return nil, err
		}
		if recID == "" && !matches(ev.Title) {
			continue
		}
		ev.UID = masterUID(ev.ExternalID)
		ev.RecurrenceID = parseStoredTime(recID, s.location)
		ev.ExceptionDates = decodeTimes(exDates, s.location)
		ev.RecurrenceDates = decodeTimes(rDates, s.location)
		ev.Status = status
		ev.RecurrenceRange = recRange
		stored = append(stored, ev)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return s.expandStoredEvents(stored, start, end), nil
}

// SyncSource reads one calendar again, and keeps what went wrong for Settings.
func (s *CalendarService) SyncSource(ctx context.Context, sourceID string) (int, error) {
	count, err := s.syncSource(ctx, sourceID)
	if errors.Is(err, context.Canceled) {
		return count, err // Horizon is stopping
	}
	problem := ""
	if err != nil {
		problem = SyncProblem(err)
	}
	if _, saveErr := s.db.Exec(`UPDATE calendar_sources SET last_error = ?1 WHERE id = ?2 AND last_error != ?1`, problem, sourceID); saveErr != nil {
		logs.Warnf("calendar: remember sync result: %v", saveErr)
	}
	return count, err
}

func (s *CalendarService) syncSource(ctx context.Context, sourceID string) (int, error) {
	var src struct {
		CalendarName string
		Name         string
		Type         string
		URL          string
		Username     string
		Password     string
	}
	err := s.db.QueryRow(`SELECT name, type, url, calendar_name, username, password_encrypted FROM calendar_sources WHERE id = ?`, sourceID).
		Scan(&src.Name, &src.Type, s.db.Secret(&src.URL), &src.CalendarName, &src.Username, s.db.Secret(&src.Password))
	if err != nil {
		return 0, err
	}

	var events []caldav.ParsedEvent
	var from, to time.Time
	asked := time.Now()
	switch src.Type {
	case "caldav":
		from, to = asked.AddDate(-1, 0, 0), asked.AddDate(5, 0, 0)
		events, err = s.client.FetchCalDAV(ctx, src.URL, src.Username, src.Password, src.CalendarName, src.Name, from, to)
	case "ics_url":
		events, err = s.client.FetchICSURL(ctx, src.URL)
	default:
		return 0, nil
	}
	err = withoutAddress(err)
	// What the other calendars sent is still saved, but nothing is removed: the
	// events of the one that failed would look deleted.
	partial := err
	if err != nil && !errors.Is(err, caldav.ErrPartial) {
		return 0, err
	}

	if src.Type == "caldav" {
		_ = s.syncResolvedCalendarMetadata(sourceID, src.URL, src.Username, src.Password, src.CalendarName, src.Name)
	}
	count, err := s.storeSynced(ctx, sourceID, events, asked, from, to, partial == nil)
	if err != nil {
		return 0, err
	}
	return count, partial
}

func (s *CalendarService) upsertEvent(q querier, sourceID string, ev caldav.ParsedEvent) error {
	externalID := caldav.EventExternalID(ev)
	var existingID string
	err := q.QueryRow(`SELECT id FROM calendar_events WHERE source_id = ? AND external_id = ?`,
		sourceID, externalID).Scan(&existingID)

	endAt := ev.EndAt
	if endAt.IsZero() {
		if ev.AllDay {
			endAt = ev.StartAt.Add(24 * time.Hour)
		} else {
			endAt = ev.StartAt.Add(time.Hour)
		}
	}

	if err == sql.ErrNoRows {
		id := uuid.New().String()
		_, err = q.Exec(`
			INSERT INTO calendar_events (id, source_id, external_id, calendar_name, calendar_color, title, description, location,
				start_at, end_at, all_day, recurrence_rule, recurrence_id, exception_dates, recurrence_dates, status, recurrence_range, synced_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		`, id, sourceID, externalID, ev.CalendarName, ev.CalendarColor, ev.Summary, ev.Description, ev.Location,
			ev.StartAt.Format(time.RFC3339), endAt.Format(time.RFC3339),
			ev.AllDay, ev.RecurrenceRule, encodeRecurrenceID(ev.RecurrenceID),
			encodeTimes(ev.ExceptionDates), encodeTimes(ev.RecurrenceDates), ev.Status, ev.RecurrenceRange)
		return err
	}
	if err != nil {
		return err
	}

	values := []any{ev.CalendarName, ev.CalendarColor, ev.Summary, ev.Description, ev.Location,
		ev.StartAt.Format(time.RFC3339), endAt.Format(time.RFC3339), ev.AllDay, ev.RecurrenceRule, encodeRecurrenceID(ev.RecurrenceID),
		encodeTimes(ev.ExceptionDates), encodeTimes(ev.RecurrenceDates), ev.Status, ev.RecurrenceRange}
	// Most events are the same every time, and writing them again wears out an SD card.
	_, err = q.Exec(`
		UPDATE calendar_events SET calendar_name = ?, calendar_color = ?, title = ?, description = ?, location = ?,
			start_at = ?, end_at = ?, all_day = ?, recurrence_rule = ?, recurrence_id = ?, exception_dates = ?,
			recurrence_dates = ?, status = ?, recurrence_range = ?, synced_at = CURRENT_TIMESTAMP
		WHERE id = ? AND (synced_at IS NULL OR
			(calendar_name, calendar_color, title, description, location, start_at, end_at, all_day, recurrence_rule,
			 recurrence_id, exception_dates, recurrence_dates, status, recurrence_range)
			IS NOT (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?))
	`, append(append(values, existingID), values...)...)
	return err
}

func (s *CalendarService) CreateEvent(ctx context.Context, sourceID, calendarName, title, description, location string, startAt, endAt time.Time, allDay bool, repeat string, until time.Time) (*CalendarEvent, error) {
	rule, err := s.repeatRule(repeat, startAt, until, allDay)
	if err != nil {
		return nil, err
	}
	startAt, endAt = s.onChosenDay(rule, startAt, endAt)
	var src struct {
		CalendarName string
		Type         string
		URL          string
		Username     string
		Password     string
		Color        string
		Name         string
		Active       bool
	}
	err = s.db.QueryRow(`SELECT calendar_name, type, url, username, password_encrypted, color, name, active FROM calendar_sources WHERE id = ?`, sourceID).
		Scan(&src.CalendarName, &src.Type, s.db.Secret(&src.URL), &src.Username, s.db.Secret(&src.Password), &src.Color, &src.Name, &src.Active)
	if err != nil {
		if err == sql.ErrNoRows {
			return nil, fmt.Errorf("calendar source not found")
		}
		return nil, err
	}
	if !src.Active {
		return nil, fmt.Errorf("selected calendar is inactive")
	}
	if src.Type == "caldav" {
		targetCalendarName := src.CalendarName
		if strings.TrimSpace(calendarName) != "" {
			targetCalendarName = strings.TrimSpace(calendarName)
		}
		_ = s.syncResolvedCalendarMetadata(sourceID, src.URL, src.Username, src.Password, targetCalendarName, src.Name)

		parsed, err := s.client.CreateCalDAVEvent(ctx, src.URL, src.Username, src.Password, targetCalendarName, src.Name, title, description, location, startAt, endAt, allDay, rule)
		if err != nil {
			return nil, err
		}

		s.markChanged(sourceID, parsed.UID)
		if err := s.upsertEvent(s.db, sourceID, parsed); err != nil {
			return nil, err
		}

		return s.oneEvent(ctx, "e.source_id = ? AND e.external_id = ?", sourceID, parsed.UID)
	}

	uid := uuid.New().String()
	eventID := uuid.New().String()
	_, err = s.db.Exec(`
		INSERT INTO calendar_events (id, source_id, external_id, title, description, location, start_at, end_at, all_day, calendar_name, recurrence_rule)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		eventID, sourceID, uid, title, description, location, startAt.Format(time.RFC3339), endAt.Format(time.RFC3339), allDay, src.Name, rule,
	)
	if err != nil {
		return nil, fmt.Errorf("failed to save event: %w", err)
	}

	return s.oneEvent(ctx, "e.id = ?", eventID)
}

func (s *CalendarService) syncResolvedCalendarMetadata(sourceID, endpoint, username, password, calendarName, sourceName string) error {
	calendars, err := s.client.ListCalendars(context.Background(), endpoint, username, password)
	if err != nil {
		return err
	}
	for _, calendar := range calendars {
		if (calendarName != "" && calendar.Name == calendarName) || (calendarName == "" && calendar.Name == sourceName) || strings.TrimRight(calendar.Path, "/") == strings.TrimRight(endpoint, "/") {
			_, err := s.db.Exec(`UPDATE calendar_sources SET calendar_name = COALESCE(NULLIF(?, ''), calendar_name), color = COALESCE(NULLIF(?, ''), color) WHERE id = ?`, calendar.Name, calendar.Color, sourceID)
			return err
		}
	}
	return nil
}

// ErrReadOnlyCalendar covers calendars Horizon only subscribes to.
var ErrReadOnlyCalendar = errors.New("this calendar is subscribed by link, so change the event where it was created")

// ErrRepeatingEventTime protects a series from moving to the date of one repeat.
var ErrRepeatingEventTime = errors.New("change the date or time of a repeating event in your calendar app")

// ErrRepeatElsewhere covers calendars whose repeats Horizon does not rewrite.
var ErrRepeatElsewhere = errors.New("change how often this repeats in your calendar app")

// BadEvent is a problem with what someone filled in, in words they can act on.
type BadEvent string

func (e BadEvent) Error() string { return string(e) }

type editableEvent struct {
	sourceID, uid     string
	rule, exceptions  string
	start, end        time.Time
	allDay, repeating bool
	sourceType        string
	account           caldav.Account
}

func (s *CalendarService) editableEvent(ctx context.Context, id string) (editableEvent, error) {
	var e editableEvent
	var start, end, recurrenceID, dates string
	var addedHere bool
	err := s.db.QueryRowContext(ctx, `SELECT e.source_id, e.external_id, e.start_at, e.end_at, e.all_day,
			COALESCE(e.recurrence_rule, ''), COALESCE(e.recurrence_id, ''), COALESCE(e.recurrence_dates, ''), COALESCE(e.exception_dates, ''),
			cs.type, cs.url, COALESCE(cs.username, ''), COALESCE(cs.password_encrypted, ''), COALESCE(cs.calendar_name, ''), cs.name, e.synced_at IS NULL
		FROM calendar_events e JOIN calendar_sources cs ON cs.id = e.source_id WHERE e.id = ?`, id).
		Scan(&e.sourceID, &e.uid, &start, &end, &e.allDay, &e.rule, &recurrenceID, &dates, &e.exceptions, &e.sourceType,
			s.db.Secret(&e.account.Endpoint), &e.account.Username, s.db.Secret(&e.account.Password), &e.account.CalendarName, &e.account.SourceName, &addedHere)
	if err != nil {
		return e, err
	}
	e.uid = masterUID(e.uid)
	e.start, e.end = parseStoredTime(start, s.location), parseStoredTime(end, s.location)
	e.repeating = e.rule != "" || recurrenceID != "" || dates != ""
	if e.sourceType == "ics_url" && !addedHere {
		return e, ErrReadOnlyCalendar
	}
	return e, nil
}

// EventChange holds what someone changed; nil leaves a field as it is.
type EventChange struct {
	Title, Description, Location *string
	Start, End                   *time.Time
	AllDay                       *bool
	// ShownStart is when the repeat that was opened starts, before the change.
	ShownStart *time.Time
	// Repeat is how often it happens from now on, and Until its last day or zero.
	Repeat *string
	Until  time.Time
}

// UpdateEvent saves to the calendar server first, so Horizon never shows a
// change that phones will not get.
func (s *CalendarService) UpdateEvent(ctx context.Context, id string, change EventChange) (*CalendarEvent, error) {
	s.seriesMu.Lock()
	defer s.seriesMu.Unlock()
	event, err := s.editableEvent(ctx, id)
	if err != nil {
		return nil, err
	}
	if change.Repeat != nil && event.sourceType != LocalCalendar {
		return nil, ErrRepeatElsewhere
	}
	edit := caldav.EventEdit{Title: change.Title, Description: change.Description, Location: change.Location}
	start, end, whole := event.start, event.end, event.allDay
	rule, exceptions := event.rule, decodeTimes(event.exceptions, s.location)
	if change.Start != nil {
		start = *change.Start
	}
	if change.End != nil {
		end = *change.End
	}
	if change.AllDay != nil {
		whole = *change.AllDay
	}
	// An event that stops repeating stays where it was opened.
	stops := change.Repeat != nil && *change.Repeat == ""
	if stops {
		exceptions = nil
	}
	if !start.Equal(event.start) || !end.Equal(event.end) || whole != event.allDay {
		if end.Before(start) {
			return nil, BadEvent("the event must end after it starts")
		}
		if event.repeating && !stops {
			if event.sourceType != LocalCalendar || change.ShownStart == nil || change.Start == nil {
				return nil, ErrRepeatingEventTime
			}
			newStart, newEnd := start, end
			start, end = s.moveSeries(event.start, *change.ShownStart, newStart, newEnd)
			if change.Repeat == nil {
				if rule, err = s.moveRule(event.rule, event.start, start, whole); err != nil {
					return nil, err
				}
			}
			for i, skipped := range exceptions {
				exceptions[i], _ = s.moveSeries(skipped, *change.ShownStart, newStart, newEnd)
			}
		}
		edit.Start, edit.End, edit.AllDay = start, end, whole
	}
	if change.Repeat != nil {
		if rule, err = s.repeatRule(*change.Repeat, start, change.Until, whole); err != nil {
			return nil, err
		}
		if first, last := s.onChosenDay(rule, start, end); !first.Equal(start) {
			start, end = first, last
			edit.Start, edit.End, edit.AllDay = start, end, whole
		}
	}
	if event.sourceType == "caldav" {
		if err := s.client.UpdateEvent(ctx, event.account, event.uid, edit); err != nil {
			return nil, err
		}
		s.markChanged(event.sourceID, event.uid)
	}

	if stops && event.repeating {
		if err := s.deleteSplits(ctx, event, time.Time{}); err != nil {
			return nil, err
		}
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE calendar_events SET title = COALESCE(?, title), description = COALESCE(?, description),
		location = COALESCE(?, location), start_at = ?, end_at = ?, all_day = ?, recurrence_rule = ?, exception_dates = ? WHERE id = ?`,
		change.Title, change.Description, change.Location, start.Format(time.RFC3339), end.Format(time.RFC3339), whole, rule, encodeTimes(exceptions), id); err != nil {
		return nil, err
	}
	return s.oneEvent(ctx, "e.id = ?", id)
}

// moveSeries applies the change someone made to one repeat to the first one, so
// the whole series shifts by the same number of days.
func (s *CalendarService) moveSeries(first, shown, start, end time.Time) (time.Time, time.Time) {
	civil := func(t time.Time) time.Time {
		y, m, d := t.In(s.location).Date()
		return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	}
	days := int(civil(start).Sub(civil(shown)) / (24 * time.Hour))
	length := int(civil(end).Sub(civil(start)) / (24 * time.Hour))
	y, m, d := first.In(s.location).Date()
	at := func(days int, clock time.Time) time.Time {
		clock = clock.In(s.location)
		return time.Date(y, m, d+days, clock.Hour(), clock.Minute(), 0, 0, s.location)
	}
	return at(days, start), at(days+length, end)
}

// DeleteEvent removes the event, and every repeat of it, everywhere.
func (s *CalendarService) DeleteEvent(ctx context.Context, id string) error {
	event, err := s.editableEvent(ctx, id)
	if err != nil {
		return err
	}
	if event.sourceType == "caldav" {
		if err := s.client.DeleteEvent(ctx, event.account, event.uid); err != nil {
			return err
		}
		s.markChanged(event.sourceID, event.uid)
	}
	if err := s.deleteSplits(ctx, event, time.Time{}); err != nil {
		return err
	}
	_, err = s.db.ExecContext(ctx, `DELETE FROM calendar_events
		WHERE source_id = (SELECT source_id FROM calendar_events WHERE id = ?1)
		AND (external_id = ?2 OR substr(external_id, 1, length(?2) + 1) = ?2 || '/')`, id, event.uid)
	return err
}

func (s *CalendarService) GetSourceName(id string) string {
	var name string
	_ = s.db.QueryRow(`SELECT name FROM calendar_sources WHERE id = ?`, id).Scan(&name)
	return name
}

type SyncResult struct {
	SourceID   string `json:"sourceId"`
	SourceName string `json:"sourceName"`
	EventCount int    `json:"eventCount"`
	Error      string `json:"error,omitempty"`
}

// SyncAllSources refreshes every active calendar now.
func (s *CalendarService) SyncAllSources(ctx context.Context) []SyncResult {
	return s.syncSources(ctx, func(CalendarSource) bool { return true })
}

// SyncDueSources refreshes the calendars whose own interval has passed. A
// calendar that failed waits its interval too, rather than being asked nonstop.
func (s *CalendarService) SyncDueSources(ctx context.Context) []SyncResult {
	return s.syncSources(ctx, func(src CalendarSource) bool {
		s.attemptMu.Lock()
		defer s.attemptMu.Unlock()
		return time.Since(s.attempts[src.ID]) >= time.Duration(max(src.SyncIntervalMin, 1))*time.Minute-5*time.Second
	})
}

func (s *CalendarService) syncSources(ctx context.Context, due func(CalendarSource) bool) []SyncResult {
	sources, err := s.ListSources()
	if err != nil {
		logs.Warnf("list sources for sync: %v", err)
		return nil
	}

	var results []SyncResult
	for _, src := range sources {
		if !src.Active || src.Type == LocalCalendar || !due(src) {
			continue
		}
		s.attemptMu.Lock()
		s.attempts[src.ID] = time.Now()
		s.attemptMu.Unlock()
		count, err := s.SyncSource(ctx, src.ID)
		r := SyncResult{SourceID: src.ID, SourceName: src.Name, EventCount: count}
		if err != nil {
			logs.Warnf("sync source %s (%s): %v", src.Name, src.ID, err)
			r.Error = SyncProblem(err)
		} else {
			logs.Infof("synced %d events from %s", count, src.Name)
		}
		results = append(results, r)
	}
	return results
}

// withoutAddress drops the address from a failed request. A private calendar
// link is as good as a password, so it must not reach a log or another screen.
func withoutAddress(err error) error {
	var failed *url.Error
	if errors.As(err, &failed) {
		return fmt.Errorf("%s: %w", strings.ToLower(failed.Op), failed.Err)
	}
	return err
}

// SyncProblem says what went wrong in words that are safe to show to everyone.
func SyncProblem(err error) string {
	switch {
	case errors.Is(err, caldav.ErrPartial):
		return "some of its calendars could not be read"
	case errors.Is(err, context.DeadlineExceeded):
		return "it took too long to answer"
	default:
		return "could not be read. Check its address and sign-in in Settings"
	}
}
