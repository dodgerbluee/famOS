package caldav

import (
	"fmt"
	"time"

	"github.com/emersion/go-ical"
)

// How many years of clock changes must follow the same rule before it is
// written as one.
const zoneYears = 10

type clockChange struct {
	at            time.Time // on the clock that was right until then
	before, after int       // seconds east of UTC
	name          string
}

// timezoneComponent describes a timezone the way calendar files want it, so any
// phone can tell when a repeating event happens after the clocks change.
func timezoneComponent(loc *time.Location, start time.Time) *ical.Component {
	zone := ical.NewComponent(ical.CompTimezone)
	zone.Props.SetText(ical.PropTimezoneID, loc.String())
	year := start.In(loc).Year() - 1
	first := clockChanges(loc, year)
	if len(first) == 0 {
		name, offset := start.In(loc).Zone()
		zone.Children = append(zone.Children, observance(clockChange{at: time.Date(1970, 1, 1, 0, 0, 0, 0, time.UTC), before: offset, after: offset, name: name}, ""))
		return zone
	}
	rules := make([]string, len(first))
	for i, change := range first {
		if rules[i] = yearlyRule(loc, year, i, change); rules[i] == "" {
			// No simple rule, so list every change instead.
			for y := year; y < year+zoneYears; y++ {
				for _, change := range clockChanges(loc, y) {
					zone.Children = append(zone.Children, observance(change, ""))
				}
			}
			return zone
		}
	}
	for i, change := range first {
		zone.Children = append(zone.Children, observance(change, rules[i]))
	}
	return zone
}

func clockChanges(loc *time.Location, year int) []clockChange {
	var changes []clockChange
	t, end := time.Date(year, 1, 1, 0, 0, 0, 0, loc), time.Date(year+1, 1, 1, 0, 0, 0, 0, loc)
	for {
		_, next := t.ZoneBounds()
		if next.IsZero() || !next.Before(end) {
			return changes
		}
		_, before := t.Zone()
		name, after := next.In(loc).Zone()
		if before != after {
			changes = append(changes, clockChange{at: next.UTC().Add(time.Duration(before) * time.Second), before: before, after: after, name: name})
		}
		t = next.In(loc)
	}
}

// yearlyRule is empty when the change does not fall on the same weekday of the
// same month every year, such as the second Sunday of March.
func yearlyRule(loc *time.Location, year, index int, change clockChange) string {
	nth, last := (change.at.Day()-1)/7+1, true
	for y := year; y < year+zoneYears; y++ {
		changes := clockChanges(loc, y)
		if index >= len(changes) {
			return ""
		}
		c := changes[index]
		if c.at.Month() != change.at.Month() || c.at.Weekday() != change.at.Weekday() || c.at.Hour() != change.at.Hour() || c.before != change.before || c.after != change.after {
			return ""
		}
		if (c.at.Day()-1)/7+1 != nth {
			nth = 0
		}
		last = last && c.at.AddDate(0, 0, 7).Month() != c.at.Month()
	}
	if last {
		nth = -1
	}
	if nth == 0 {
		return ""
	}
	day := [...]string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}[change.at.Weekday()]
	return fmt.Sprintf("FREQ=YEARLY;BYMONTH=%d;BYDAY=%d%s", change.at.Month(), nth, day)
}

func observance(change clockChange, rule string) *ical.Component {
	kind := ical.CompTimezoneStandard
	if change.after > change.before {
		kind = ical.CompTimezoneDaylight
	}
	part := ical.NewComponent(kind)
	set := func(name, value string) {
		prop := ical.NewProp(name)
		prop.Value = value
		part.Props.Set(prop)
	}
	offset := func(seconds int) string {
		sign := '+'
		if seconds < 0 {
			sign, seconds = '-', -seconds
		}
		return fmt.Sprintf("%c%02d%02d", sign, seconds/3600, seconds/60%60)
	}
	set(ical.PropDateTimeStart, change.at.Format("20060102T150405"))
	set(ical.PropTimezoneOffsetFrom, offset(change.before))
	set(ical.PropTimezoneOffsetTo, offset(change.after))
	set(ical.PropTimezoneName, change.name)
	if rule != "" {
		set(ical.PropRecurrenceRule, rule)
	}
	return part
}

// ownZone is the timezone an event is written in, or nil for UTC and for names
// that only the app that wrote them knows.
func ownZone(event *ical.Component) *time.Location {
	start := event.Props.Get(ical.PropDateTimeStart)
	if start == nil || start.Params.Get(ical.PropTimezoneID) == "" {
		return nil
	}
	loc, err := time.LoadLocation(start.Params.Get(ical.PropTimezoneID))
	if err != nil {
		return nil
	}
	return loc
}

// zoneFor keeps an event in its own timezone. One that repeats needs one: "8 PM
// on weekdays" is another day and, half of the year, another hour in UTC.
func zoneFor(calendar *ical.Calendar, event *ical.Component, start time.Time, home *time.Location) *time.Location {
	if loc := ownZone(event); loc != nil {
		return loc
	}
	repeats := event.Props.Get(ical.PropRecurrenceRule) != nil || event.Props.Get(ical.PropRecurrenceDates) != nil
	if !repeats || home == nil || home.String() == "UTC" || home.String() == "Local" {
		return time.UTC
	}
	for _, child := range calendar.Children {
		if name, _ := child.Props.Text(ical.PropTimezoneID); child.Name == ical.CompTimezone && name == home.String() {
			return home
		}
	}
	calendar.Children = append([]*ical.Component{timezoneComponent(home, start)}, calendar.Children...)
	return home
}
