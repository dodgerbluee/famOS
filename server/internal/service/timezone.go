package service

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"regexp"
	"time"
)

var untilTime = regexp.MustCompile(`UNTIL=(\d{8}T\d{6})Z`)

// SaveTimezone stores the household's timezone. Events in Horizon's own
// calendar and the dates in its own task lists keep the time that was typed:
// dinner at six stays at six.
func SaveTimezone(tx *sql.Tx, before, timezone string) error {
	encoded, _ := json.Marshal(timezone)
	if _, err := tx.Exec(`INSERT INTO app_settings (key, value) VALUES ('display_timezone', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, string(encoded)); err != nil {
		return err
	}
	from, err := time.LoadLocation(before)
	if err != nil {
		return err
	}
	to, err := time.LoadLocation(timezone)
	if err != nil {
		return err
	}
	if from.String() == to.String() {
		return nil
	}
	move := func(t time.Time) time.Time {
		t = t.In(from)
		return time.Date(t.Year(), t.Month(), t.Day(), t.Hour(), t.Minute(), t.Second(), 0, to)
	}
	text := func(raw string) string {
		t := parseStoredTime(raw, from)
		if t.IsZero() {
			return raw
		}
		return move(t).Format(time.RFC3339)
	}
	list := func(raw string) string {
		times := decodeTimes(raw, from)
		for i := range times {
			times[i] = move(times[i])
		}
		return encodeTimes(times)
	}
	rule := func(raw string) string {
		return untilTime.ReplaceAllStringFunc(raw, func(part string) string {
			until, err := time.Parse("20060102T150405", untilTime.FindStringSubmatch(part)[1])
			if err != nil {
				return part
			}
			return "UNTIL=" + move(until).UTC().Format("20060102T150405Z")
		})
	}
	if err := rewrite(tx, "calendar_events", "source_id IN (SELECT id FROM calendar_sources WHERE type = '"+LocalCalendar+"')", map[string]func(string) string{
		"start_at": text, "end_at": text, "recurrence_rule": rule, "exception_dates": list, "recurrence_dates": list,
	}); err != nil {
		return err
	}
	return rewrite(tx, "task_items", "TRUE", map[string]func(string) string{"start_date": text, "due_date": text, "end_date": text})
}

// rewrite changes some text columns of the rows that match.
func rewrite(tx *sql.Tx, table, where string, columns map[string]func(string) string) error {
	for column, change := range columns {
		// The empty text added to it keeps the driver from reading a date.
		rows, err := tx.Query(fmt.Sprintf(`SELECT id, %[1]s || '' FROM %[2]s WHERE COALESCE(%[1]s, '') != '' AND %[3]s`, column, table, where))
		if err != nil {
			return err
		}
		changed := map[string]string{}
		for rows.Next() {
			var id, value string
			if err := rows.Scan(&id, &value); err != nil {
				rows.Close()
				return err
			}
			if next := change(value); next != value {
				changed[id] = next
			}
		}
		if err := rows.Close(); err != nil {
			return err
		}
		for id, value := range changed {
			if _, err := tx.Exec(fmt.Sprintf(`UPDATE %s SET %s = ? WHERE id = ?`, table, column), value, id); err != nil {
				return err
			}
		}
	}
	return nil
}
