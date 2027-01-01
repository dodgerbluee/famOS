package service

import (
	"context"
	"database/sql"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/caldav"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

type querier interface {
	Exec(query string, args ...any) (sql.Result, error)
	QueryRow(query string, args ...any) *sql.Row
}

func changeKey(sourceID, uid string) string { return sourceID + "\x00" + uid }

// markChanged notes that Horizon just changed an event on the calendar server.
// A sync that asked before this moment still has the old answer. Call it before
// saving the change here: the sync then either skips the event or is done.
func (s *CalendarService) markChanged(sourceID, uid string) {
	s.changedMu.Lock()
	defer s.changedMu.Unlock()
	for key, at := range s.changed {
		if time.Since(at) > time.Hour {
			delete(s.changed, key)
		}
	}
	s.changed[changeKey(sourceID, uid)] = time.Now()
}

func (s *CalendarService) changedSince(sourceID, uid string, asked time.Time) bool {
	s.changedMu.Lock()
	defer s.changedMu.Unlock()
	at, ok := s.changed[changeKey(sourceID, uid)]
	return ok && !at.Before(asked)
}

// storeSynced saves what a calendar answered. With complete, it also removes
// what the calendar no longer has.
func (s *CalendarService) storeSynced(ctx context.Context, sourceID string, events []caldav.ParsedEvent, asked, from, to time.Time, complete bool) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	count := 0
	seen := make(map[string]bool, len(events))
	for _, ev := range events {
		// It is still on the calendar even if saving the newest version fails.
		seen[caldav.EventExternalID(ev)] = true
		if s.changedSince(sourceID, ev.UID, asked) {
			continue
		}
		if err := s.upsertEvent(tx, sourceID, ev); err != nil {
			logs.Warnf("upsert event %s: %v", ev.UID, err)
			continue
		}
		count++
	}
	if complete {
		if err := s.pruneMissingEvents(tx, sourceID, seen, asked, from, to); err != nil {
			return 0, err
		}
		if _, err := tx.Exec(`UPDATE calendar_sources SET last_synced_at = CURRENT_TIMESTAMP WHERE id = ?`, sourceID); err != nil {
			return 0, err
		}
	}
	return count, tx.Commit()
}

// pruneMissingEvents removes the events that should have been in the answer and
// were not. Events outside from and to were not asked for, so they stay; zero
// times mean that everything was asked for.
func (s *CalendarService) pruneMissingEvents(tx *sql.Tx, sourceID string, seen map[string]bool, asked, from, to time.Time) error {
	rows, err := tx.Query(`SELECT id, external_id, start_at, COALESCE(end_at, ''), all_day, COALESCE(recurrence_rule, ''),
			COALESCE(recurrence_dates, ''), COALESCE(exception_dates, '')
		FROM calendar_events WHERE source_id = ? AND synced_at IS NOT NULL`, sourceID)
	if err != nil {
		return err
	}
	defer rows.Close()
	missing := map[string][]string{} // row ids by event
	expected := map[string]bool{}
	for rows.Next() {
		var id, externalID, start, end, dates, skipped string
		var ev caldav.ParsedEvent
		if err := rows.Scan(&id, &externalID, &start, &end, &ev.AllDay, &ev.RecurrenceRule, &dates, &skipped); err != nil {
			return err
		}
		uid := masterUID(externalID)
		if seen[externalID] || s.changedSince(sourceID, uid, asked) {
			continue
		}
		missing[uid] = append(missing[uid], id)
		if from.IsZero() || seen[uid] {
			expected[uid] = true
		}
		if expected[uid] {
			continue
		}
		ev.UID = uid
		ev.StartAt, ev.EndAt = parseStoredTime(start, s.location), parseStoredTime(end, s.location)
		ev.RecurrenceDates, ev.ExceptionDates = decodeTimes(dates, s.location), decodeTimes(skipped, s.location)
		// Two days to spare, as servers differ in how they place whole days.
		if len(caldav.Expand([]caldav.ParsedEvent{ev}, from.AddDate(0, 0, 2), to.AddDate(0, 0, -2))) > 0 {
			expected[uid] = true
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	for uid, ids := range missing {
		if !expected[uid] {
			continue
		}
		for _, id := range ids {
			if _, err := tx.Exec(`DELETE FROM calendar_events WHERE id = ?`, id); err != nil {
				return err
			}
		}
	}
	return nil
}
