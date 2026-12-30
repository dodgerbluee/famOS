package caldav

import (
	"errors"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/teambition/rrule-go"
)

type instanceKey struct {
	sourceID string
	uid      string
	day      int // YYYYMMDD civil date; used for all-day / DATE values
	at       int64
}

type seriesKey struct {
	sourceID string
	uid      string
}

type cancelledFrom struct {
	sourceID string
	uid      string
	from     time.Time
	allDay   bool
}

func instanceKeyOf(ev ParsedEvent, t time.Time) instanceKey {
	if ev.AllDay || isCivilMidnight(t) {
		y, m, d := t.Date()
		return instanceKey{sourceID: ev.SourceID, uid: ev.UID, day: y*10000 + int(m)*100 + d}
	}
	return instanceKey{sourceID: ev.SourceID, uid: ev.UID, at: t.UTC().Unix()}
}

func seriesKeyOf(ev ParsedEvent) seriesKey {
	return seriesKey{sourceID: ev.SourceID, uid: ev.UID}
}

func isCivilMidnight(t time.Time) bool {
	if t.IsZero() {
		return false
	}
	h, min, s := t.Clock()
	return h == 0 && min == 0 && s == 0 && t.Nanosecond() == 0
}

func isThisAndFuture(rangeParam string) bool {
	return strings.EqualFold(strings.TrimSpace(rangeParam), "THISANDFUTURE")
}

// Expand turns stored VEVENTs (masters with RRULE, exceptions, singles) into
// concrete instances that overlap [from, to).
func Expand(events []ParsedEvent, from, to time.Time) []ParsedEvent {
	if to.Before(from) {
		from, to = to, from
	}

	overrides := map[instanceKey]ParsedEvent{}
	cancelled := map[instanceKey]bool{}
	cancelledSeries := map[seriesKey]bool{}
	var cancelledFromList []cancelledFrom
	var masters []ParsedEvent
	var singles []ParsedEvent

	for _, ev := range events {
		if !ev.RecurrenceID.IsZero() {
			if isCancelled(ev.Status) {
				if isThisAndFuture(ev.RecurrenceRange) {
					cancelledFromList = append(cancelledFromList, cancelledFrom{
						sourceID: ev.SourceID,
						uid:      ev.UID,
						from:     ev.RecurrenceID,
						allDay:   ev.AllDay || isCivilMidnight(ev.RecurrenceID),
					})
				} else {
					cancelled[instanceKeyOf(ev, ev.RecurrenceID)] = true
				}
				continue
			}
			overrides[instanceKeyOf(ev, ev.RecurrenceID)] = ev
			continue
		}
		if isCancelled(ev.Status) {
			cancelledSeries[seriesKeyOf(ev)] = true
			continue
		}
		if strings.TrimSpace(ev.RecurrenceRule) != "" || len(ev.RecurrenceDates) > 0 {
			masters = append(masters, ev)
			continue
		}
		singles = append(singles, ev)
	}

	out := make([]ParsedEvent, 0, len(events))
	for _, ev := range singles {
		if cancelledSeries[seriesKeyOf(ev)] {
			continue
		}
		if overlaps(ev.StartAt, eventEnd(ev), from, to) {
			out = append(out, ev)
		}
	}

	for _, ev := range masters {
		if cancelledSeries[seriesKeyOf(ev)] {
			continue
		}
		duration := eventEnd(ev).Sub(ev.StartAt)
		if duration <= 0 {
			if ev.AllDay {
				duration = 24 * time.Hour
			} else {
				duration = time.Hour
			}
		}
		starts, err := occurrenceStarts(ev, from, to, duration)
		if err != nil {
			if !occurrenceCancelled(ev, ev.StartAt, cancelled, cancelledFromList) && overlaps(ev.StartAt, ev.StartAt.Add(duration), from, to) {
				out = append(out, ev)
			}
			continue
		}
		for _, occ := range starts {
			if occurrenceCancelled(ev, occ, cancelled, cancelledFromList) {
				continue
			}
			k := instanceKeyOf(ev, occ)
			if ov, ok := overrides[k]; ok {
				if !isCancelled(ov.Status) && overlaps(ov.StartAt, eventEnd(ov), from, to) {
					out = append(out, ov)
				}
				delete(overrides, k)
				continue
			}
			inst := ev
			inst.StartAt = afterClockChange(ev.StartAt, occ)
			inst.EndAt = inst.StartAt.Add(duration)
			if ev.AllDay {
				inst.EndAt = allDayEnd(ev, inst.StartAt)
			}
			inst.RecurrenceID = occ
			if overlaps(inst.StartAt, inst.EndAt, from, to) {
				out = append(out, inst)
			}
		}
	}

	for _, ov := range overrides {
		if cancelledSeries[seriesKeyOf(ov)] || isCancelled(ov.Status) {
			continue
		}
		if occurrenceCancelled(ov, ov.RecurrenceID, cancelled, cancelledFromList) {
			continue
		}
		if overlaps(ov.StartAt, eventEnd(ov), from, to) {
			out = append(out, ov)
		}
	}

	sort.SliceStable(out, func(i, j int) bool {
		if out[i].StartAt.Equal(out[j].StartAt) {
			return out[i].Summary < out[j].Summary
		}
		return out[i].StartAt.Before(out[j].StartAt)
	})
	return out
}

func occurrenceCancelled(ev ParsedEvent, occ time.Time, cancelled map[instanceKey]bool, fromList []cancelledFrom) bool {
	if cancelled[instanceKeyOf(ev, occ)] {
		return true
	}
	for _, c := range fromList {
		if c.sourceID != ev.SourceID || c.uid != ev.UID {
			continue
		}
		if !occ.Before(alignToMasterStart(occ, c.from, c.allDay || ev.AllDay)) {
			return true
		}
	}
	return false
}

// afterClockChange moves a repeat whose time is skipped in spring to after the
// skip. Go would give the hour before it.
func afterClockChange(master, occ time.Time) time.Time {
	loc := master.Location()
	hour, minute, second := master.Clock()
	year, month, day := occ.In(loc).Date()
	planned := time.Date(year, month, day, hour, minute, second, 0, loc)
	if h, m, _ := planned.Clock(); (h != hour || m != minute) && planned.Equal(occ) {
		_, before := planned.Zone()
		_, after := planned.Add(3 * time.Hour).Zone()
		return planned.Add(time.Duration(after-before) * time.Second)
	}
	return occ
}

// maxRepeats is more than a century of days.
const maxRepeats = 50_000

// tooOften matches rules that repeat within a day. Nobody plans a family by the
// second, and spelling out years of seconds would keep the server busy for good.
var tooOften = regexp.MustCompile(`(?i)FREQ=(SECONDLY|MINUTELY|HOURLY)`)

var errTooOften = errors.New("repeats more often than Horizon can show")

func occurrenceStarts(ev ParsedEvent, from, to time.Time, duration time.Duration) ([]time.Time, error) {
	set := rrule.Set{}
	set.DTStart(ev.StartAt)
	if strings.TrimSpace(ev.RecurrenceRule) != "" {
		if tooOften.MatchString(ev.RecurrenceRule) {
			return nil, errTooOften
		}
		rule, err := rrule.StrToRRule(untilEndOfDay(ev.RecurrenceRule, ev.StartAt.Location()))
		if err != nil {
			return nil, err
		}
		set.RRule(rule)
	}
	for _, t := range ev.RecurrenceDates {
		set.RDate(alignToMasterStart(ev.StartAt, t, ev.AllDay))
	}
	for _, t := range ev.ExceptionDates {
		set.ExDate(alignToMasterStart(ev.StartAt, t, ev.AllDay))
	}

	// Include starts that begin before the window but still overlap it.
	after := from.Add(-duration)
	if after.After(from) {
		after = from.Add(-24 * time.Hour)
	}
	var starts []time.Time
	next := set.Iterator()
	for range maxRepeats {
		start, ok := next()
		if !ok || start.After(to) {
			return starts, nil
		}
		if !start.Before(after) {
			starts = append(starts, start)
		}
	}
	return nil, errTooOften
}

var untilDate = regexp.MustCompile(`UNTIL=(\d{8})(;|$)`)

// untilEndOfDay reads an UNTIL without a time as that whole day where the event
// is. Midnight UTC would drop the last repeat west of Greenwich.
func untilEndOfDay(rule string, loc *time.Location) string {
	found := untilDate.FindStringSubmatch(rule)
	if found == nil {
		return rule
	}
	day, err := time.ParseInLocation("20060102", found[1], loc)
	if err != nil {
		return rule
	}
	until := day.AddDate(0, 0, 1).Add(-time.Second).UTC().Format("20060102T150405Z")
	return strings.Replace(rule, "UNTIL="+found[1], "UNTIL="+until, 1)
}

func alignToMasterStart(masterStart, t time.Time, allDay bool) time.Time {
	if t.IsZero() || masterStart.IsZero() {
		return t
	}
	loc := masterStart.Location()
	if loc == nil {
		loc = time.UTC
	}
	if allDay || isCivilMidnight(t) {
		y, m, d := t.Date()
		return time.Date(y, m, d, masterStart.Hour(), masterStart.Minute(), masterStart.Second(), masterStart.Nanosecond(), loc)
	}
	return t.In(loc)
}

func eventEnd(ev ParsedEvent) time.Time {
	if ev.EndAt.IsZero() || !ev.EndAt.After(ev.StartAt) {
		if ev.AllDay {
			return ev.StartAt.AddDate(0, 0, 1)
		}
		return ev.StartAt.Add(time.Hour)
	}
	return ev.EndAt
}

// allDayEnd counts whole days, since the day of a clock change has 23 or 25 hours.
func allDayEnd(master ParsedEvent, start time.Time) time.Time {
	loc := master.StartAt.Location()
	end := eventEnd(master).In(loc)
	civil := func(t time.Time) time.Time {
		y, m, d := t.Date()
		return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
	}
	days := int(civil(end).Sub(civil(master.StartAt)) / (24 * time.Hour))
	y, m, d := start.In(loc).Date()
	return time.Date(y, m, d+days, end.Hour(), end.Minute(), end.Second(), 0, loc)
}

func overlaps(start, end, from, to time.Time) bool {
	if start.IsZero() {
		return false
	}
	if !end.After(start) {
		end = start.Add(time.Nanosecond)
	}
	return start.Before(to) && end.After(from)
}

func isCancelled(status string) bool {
	s := strings.ToUpper(strings.TrimSpace(status))
	return s == "CANCELLED" || s == "CANCELED"
}
