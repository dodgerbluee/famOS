package service

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/caldav"
)

var repeatRules = map[string]string{
	"": "", "daily": "FREQ=DAILY", "weekdays": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "weekly": "FREQ=WEEKLY",
	"biweekly": "FREQ=WEEKLY;INTERVAL=2", "monthly": "FREQ=MONTHLY", "monthly-weekday": "FREQ=MONTHLY", "yearly": "FREQ=YEARLY",
}

// ErrNotRepeating means there is no single repeat to change.
var ErrNotRepeating = errors.New("this event does not repeat")

// repeatRule turns a choice from the event form into a calendar rule. until is
// the last day it may happen on, or zero.
func (s *CalendarService) repeatRule(repeat string, start, until time.Time, allDay bool) (string, error) {
	repeat, days, chosen := strings.Cut(repeat, ":")
	rule, ok := repeatRules[repeat]
	if !ok {
		return "", BadEvent("choose how often this repeats")
	}
	if rule == "" {
		return "", nil
	}
	if chosen {
		onDays, err := chosenDays(repeat, days)
		if err != nil {
			return "", err
		}
		rule += onDays
	}
	if repeat == "monthly-weekday" {
		rule += ";BYDAY=" + weekdayOfMonth(start.In(s.location))
	}
	if day := start.In(s.location); repeat == "yearly" && day.Month() == time.February && day.Day() == 29 {
		rule += ";BYMONTH=2;BYMONTHDAY=-1"
	}
	rule = lastDaysOfMonth(rule, start.In(s.location).Day())
	if until.IsZero() {
		return rule, nil
	}
	if until.Format(time.DateOnly) < start.In(s.location).Format(time.DateOnly) {
		return "", BadEvent("the last day must be on or after the first")
	}
	return endRule(rule, until, allDay, s.location), nil
}

// chosenDays reads the days in "weekly:MO,WE".
func chosenDays(repeat, days string) (string, error) {
	if repeat != "weekly" && repeat != "biweekly" {
		return "", BadEvent("only an event that repeats by the week can have its own days")
	}
	wanted := strings.Split(days, ",")
	kept := make([]string, 0, 7)
	for _, day := range weekDays {
		if slices.Contains(wanted, day) {
			kept = append(kept, day)
		}
	}
	if len(kept) == 0 || len(kept) != len(wanted) {
		return "", BadEvent("choose the days of the week that this happens on")
	}
	return ";BYDAY=" + strings.Join(kept, ","), nil
}

// weekdayOfMonth says which one of the month a day is: 2TU is the second
// Tuesday. A fifth one becomes the last, since most months have only four.
func weekdayOfMonth(day time.Time) string {
	nth := (day.Day()-1)/7 + 1
	if nth == 5 {
		nth = -1
	}
	return strconv.Itoa(nth) + weekDays[day.Weekday()]
}

// onChosenDay moves an event forward to the first day its rule names, so a rule
// for Monday and Wednesday made on a Tuesday starts on Wednesday.
func (s *CalendarService) onChosenDay(rule string, start, end time.Time) (time.Time, time.Time) {
	found := ruleDays.FindStringSubmatch(rule)
	if found == nil || !strings.HasPrefix(rule, "FREQ=WEEKLY") {
		return start, end
	}
	days := strings.Split(found[2], ",")
	for range 7 {
		if slices.Contains(days, weekDays[start.In(s.location).Weekday()]) {
			break
		}
		start, end = start.In(s.location).AddDate(0, 0, 1), end.In(s.location).AddDate(0, 0, 1)
	}
	return start, end
}

var monthDayParts = regexp.MustCompile(`;(BYMONTHDAY|BYSETPOS)=[^;]*`)

// lastDaysOfMonth keeps an event on the 31st from skipping the shorter months:
// it then falls on their last day, as monthly tasks do.
func lastDaysOfMonth(rule string, day int) string {
	if !strings.HasPrefix(rule, "FREQ=MONTHLY") || strings.Contains(rule, "BYDAY=") {
		return rule
	}
	rule = monthDayParts.ReplaceAllString(rule, "")
	if day <= 28 {
		return rule
	}
	days := make([]string, 0, 4)
	for d := 28; d <= day; d++ {
		days = append(days, strconv.Itoa(d))
	}
	return rule + ";BYMONTHDAY=" + strings.Join(days, ",") + ";BYSETPOS=-1"
}

// endRule makes a rule stop after the given day.
func endRule(rule string, last time.Time, allDay bool, loc *time.Location) string {
	parts := strings.Split(rule, ";")
	kept := parts[:0]
	for _, part := range parts {
		if !strings.HasPrefix(part, "UNTIL=") && !strings.HasPrefix(part, "COUNT=") {
			kept = append(kept, part)
		}
	}
	y, m, d := last.Date()
	until := fmt.Sprintf("%04d%02d%02d", y, m, d)
	if !allDay {
		until = time.Date(y, m, d, 23, 59, 59, 0, loc).UTC().Format("20060102T150405Z")
	}
	return strings.Join(append(kept, "UNTIL="+until), ";")
}

var (
	ruleDays = regexp.MustCompile(`(^|;)BYDAY=([^;]*)`)
	ruleEnd  = regexp.MustCompile(`(^|;)UNTIL=([^;]*)`)
	weekDays = []string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}
)

// moveRule keeps a rule true for a series that now starts on another day or at
// another time: its last day and its weekday move along.
func (s *CalendarService) moveRule(rule string, from, to time.Time, allDay bool) (string, error) {
	from, to = from.In(s.location), to.In(s.location)
	civil := func(t time.Time) time.Time { return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC) }
	days := int(civil(to).Sub(civil(from)) / (24 * time.Hour))
	if found := ruleDays.FindStringSubmatch(rule); found != nil && strings.HasPrefix(rule, "FREQ=MONTHLY") && !strings.Contains(found[2], ",") {
		if days != 0 {
			rule = ruleDays.ReplaceAllString(rule, "${1}BYDAY="+weekdayOfMonth(to))
		}
	} else if found != nil && days%7 != 0 {
		day := slices.Index(weekDays, found[2])
		if day < 0 {
			return "", BadEvent("this happens on several days of the week, so choose how it repeats to move it to other days")
		}
		moved := weekDays[((day+days)%7+7)%7]
		rule = ruleDays.ReplaceAllString(rule, "${1}BYDAY="+moved)
	}
	if strings.Contains(rule, "BYMONTH=2;BYMONTHDAY=-1") && days != 0 {
		rule = strings.ReplaceAll(rule, ";BYMONTH=2;BYMONTHDAY=-1", "")
	}
	rule = lastDaysOfMonth(rule, to.Day())
	if found := ruleEnd.FindStringSubmatch(rule); found != nil {
		last, err := time.ParseInLocation("20060102", found[2], s.location)
		if err != nil {
			if last, err = time.Parse("20060102T150405Z", found[2]); err != nil {
				return "", err
			}
		}
		rule = endRule(rule, last.In(s.location).AddDate(0, 0, days), allDay, s.location)
	}
	return rule, nil
}

// ErrRepeatGone means someone else already changed or removed this repeat.
var ErrRepeatGone = errors.New("this one was already changed or removed, so look at the calendar again")

// has tells whether the series still happens at that time by its own rule.
func (m storedSeries) has(repeat time.Time) bool {
	for _, found := range caldav.Expand([]caldav.ParsedEvent{{
		UID: m.id, StartAt: m.start, EndAt: m.end, AllDay: m.allDay,
		RecurrenceRule: m.rule, RecurrenceDates: m.dates, ExceptionDates: m.skipped,
	}}, repeat, repeat.Add(time.Second)) {
		if found.StartAt.Equal(repeat) {
			return true
		}
	}
	return false
}

type storedSeries struct {
	id, sourceID, rule string
	dates, skipped     []time.Time
	start, end         time.Time
	allDay             bool
}

func (s *CalendarService) series(ctx context.Context, id string) (editableEvent, storedSeries, error) {
	var m storedSeries
	event, err := s.editableEvent(ctx, id)
	if err != nil {
		return event, m, err
	}
	if !event.repeating {
		return event, m, ErrNotRepeating
	}
	var start, end, dates, skipped string
	err = s.db.QueryRowContext(ctx, `SELECT id, source_id, COALESCE(recurrence_rule, ''), COALESCE(exception_dates, ''), COALESCE(recurrence_dates, ''), start_at, end_at, all_day
		FROM calendar_events WHERE external_id = ? AND source_id = (SELECT source_id FROM calendar_events WHERE id = ?)`, event.uid, id).
		Scan(&m.id, &m.sourceID, &m.rule, &skipped, &dates, &start, &end, &m.allDay)
	m.start, m.end = parseStoredTime(start, s.location), parseStoredTime(end, s.location)
	m.dates, m.skipped = decodeTimes(dates, s.location), decodeTimes(skipped, s.location)
	return event, m, err
}

// SkipRepeat removes one repeat and leaves the rest.
func (s *CalendarService) SkipRepeat(ctx context.Context, id string, repeat time.Time) error {
	s.seriesMu.Lock()
	defer s.seriesMu.Unlock()
	return s.skipRepeat(ctx, id, repeat)
}

func (s *CalendarService) skipRepeat(ctx context.Context, id string, repeat time.Time) error {
	event, series, err := s.series(ctx, id)
	if err != nil {
		return err
	}
	repeat = repeat.In(s.location)
	if !series.has(repeat) {
		return ErrRepeatGone
	}
	if event.sourceType == "caldav" {
		if err := s.client.SkipRepeat(ctx, event.account, event.uid, repeat, series.allDay); err != nil {
			return err
		}
		s.markChanged(event.sourceID, event.uid)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	exceptions := encodeTimes(append(series.skipped, repeat))
	if _, err := tx.ExecContext(ctx, `UPDATE calendar_events SET exception_dates = ? WHERE id = ?`, exceptions, series.id); err != nil {
		return err
	}
	// This repeat may have been changed on its own before.
	if _, err := tx.ExecContext(ctx, `DELETE FROM calendar_events WHERE source_id = ? AND recurrence_id = ?
		AND substr(external_id, 1, length(?3) + 1) = ?3 || '/'`, series.sourceID, encodeRecurrenceID(repeat), event.uid); err != nil {
		return err
	}
	return tx.Commit()
}

// EndRepeats removes one repeat and every later one.
func (s *CalendarService) EndRepeats(ctx context.Context, id string, repeat time.Time) error {
	s.seriesMu.Lock()
	defer s.seriesMu.Unlock()
	event, series, err := s.series(ctx, id)
	if err != nil {
		return err
	}
	repeat = repeat.In(s.location)
	if !repeat.After(series.start) {
		return s.DeleteEvent(ctx, id)
	}
	if err := s.deleteSplits(ctx, event, repeat); err != nil {
		return err
	}
	rule := endRule(series.rule, repeat.AddDate(0, 0, -1), series.allDay, s.location)
	if event.sourceType == "caldav" {
		if err := s.client.EndRepeats(ctx, event.account, event.uid, rule, repeat); err != nil {
			return err
		}
		s.markChanged(event.sourceID, event.uid)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.ExecContext(ctx, `UPDATE calendar_events SET recurrence_rule = ? WHERE id = ?`, rule, series.id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM calendar_events WHERE source_id = ? AND recurrence_id >= ?
		AND substr(external_id, 1, length(?3) + 1) = ?3 || '/'`, series.sourceID, encodeRecurrenceID(repeat), event.uid); err != nil {
		return err
	}
	return tx.Commit()
}

// ChangeRepeat replaces one repeat with an event of its own.
func (s *CalendarService) ChangeRepeat(ctx context.Context, id string, repeat time.Time, title, description, location string, start, end time.Time, allDay bool) (*CalendarEvent, error) {
	s.seriesMu.Lock()
	defer s.seriesMu.Unlock()
	event, series, err := s.series(ctx, id)
	if err != nil {
		return nil, err
	}
	if !series.has(repeat.In(s.location)) {
		return nil, ErrRepeatGone
	}
	base, err := s.oneEvent(ctx, "e.id = ?", series.id)
	if err != nil {
		return nil, err
	}
	created, err := s.CreateEvent(ctx, series.sourceID, base.SourceCalendarName, title, description, location, start, end, allDay, "", time.Time{})
	if err != nil {
		return nil, err
	}
	if err := s.skipRepeat(ctx, id, repeat); err != nil {
		// Better one unchanged repeat than the same one twice.
		return nil, errors.Join(err, s.DeleteEvent(context.WithoutCancel(ctx), created.ID))
	}
	// Remembered so that it goes when the series does.
	_, err = s.db.ExecContext(ctx, `UPDATE calendar_events SET split_from = ?, split_at = ? WHERE id = ?`, event.uid, encodeRecurrenceID(repeat), created.ID)
	return created, err
}

// deleteSplits removes the events that replaced repeats of a series, from the
// given repeat on, or all of them for a zero time.
func (s *CalendarService) deleteSplits(ctx context.Context, series editableEvent, from time.Time) error {
	rows, err := s.db.QueryContext(ctx, `SELECT id, external_id FROM calendar_events WHERE source_id = ? AND split_from = ? AND split_at >= ?`,
		series.sourceID, series.uid, encodeRecurrenceID(from))
	if err != nil {
		return err
	}
	defer rows.Close()
	type split struct{ id, uid string }
	var splits []split
	for rows.Next() {
		var found split
		if err := rows.Scan(&found.id, &found.uid); err != nil {
			return err
		}
		splits = append(splits, found)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for _, found := range splits {
		if series.sourceType == "caldav" {
			if err := s.client.DeleteEvent(ctx, series.account, found.uid); err != nil {
				return err
			}
			s.markChanged(series.sourceID, found.uid)
		}
		if _, err := s.db.ExecContext(ctx, `DELETE FROM calendar_events WHERE id = ?`, found.id); err != nil {
			return err
		}
	}
	return nil
}
