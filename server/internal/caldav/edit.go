package caldav

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/emersion/go-ical"
	"github.com/emersion/go-webdav/caldav"
)

// ErrEventNotFound means the calendar server no longer has the event.
var ErrEventNotFound = errors.New("this event is no longer in the calendar")

// Account is where a calendar lives and how to sign in to it.
type Account struct {
	Endpoint, Username, Password, CalendarName, SourceName string
}

// EventEdit holds the fields to change; nil leaves a field as it is. Start and
// End are given together, along with AllDay.
type EventEdit struct {
	Title, Description, Location *string
	Start, End                   time.Time
	AllDay                       bool
}

// UpdateEvent changes one event on the server. Everything Horizon does not show,
// such as alarms and invitees, stays as it was.
func (c *CalDAVClient) UpdateEvent(ctx context.Context, account Account, uid string, edit EventEdit) error {
	client, object, err := c.findEvent(ctx, account, uid)
	if err != nil {
		return err
	}
	event := masterEvent(object.Data, uid)
	if event == nil {
		return ErrEventNotFound
	}
	applyEdit(object.Data, event, edit, time.Now(), c.location)
	if _, err := client.PutCalendarObject(ctx, object.Path, object.Data, nil); err != nil {
		return fmt.Errorf("save event to calendar: %w", err)
	}
	return nil
}

// DeleteEvent removes an event, and every repeat of it, from the server. An
// event that is already gone counts as deleted.
func (c *CalDAVClient) DeleteEvent(ctx context.Context, account Account, uid string) error {
	client, object, err := c.findEvent(ctx, account, uid)
	if errors.Is(err, ErrEventNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if err := client.RemoveAll(ctx, object.Path, nil); err != nil {
		return fmt.Errorf("delete event from calendar: %w", err)
	}
	return nil
}

func (c *CalDAVClient) findEvent(ctx context.Context, account Account, uid string) (*caldav.Client, *caldav.CalendarObject, error) {
	client, calendars, err := c.resolveCalendars(ctx, account.Endpoint, account.Username, account.Password, account.CalendarName, account.SourceName)
	if err != nil {
		return nil, nil, err
	}
	query := &caldav.CalendarQuery{
		CompRequest: caldav.CalendarCompRequest{Name: "VCALENDAR", AllProps: true, AllComps: true},
		CompFilter: caldav.CompFilter{Name: "VCALENDAR", Comps: []caldav.CompFilter{{
			Name:  "VEVENT",
			Props: []caldav.PropFilter{{Name: ical.PropUID, TextMatch: &caldav.TextMatch{Text: uid}}},
		}}},
	}
	var lastErr error
	for _, calendar := range calendars {
		objects, err := client.QueryCalendar(ctx, calendar.path, query)
		if err != nil {
			lastErr = err
			continue
		}
		// Text matching may be a substring match, so check for the exact event.
		for i := range objects {
			if objects[i].Data != nil && masterEvent(objects[i].Data, uid) != nil {
				return client, &objects[i], nil
			}
		}
	}
	if lastErr != nil {
		return nil, nil, fmt.Errorf("look up event: %w", lastErr)
	}
	return nil, nil, ErrEventNotFound
}

func masterEvent(calendar *ical.Calendar, uid string) *ical.Component {
	for _, component := range calendar.Children {
		if component.Name != ical.CompEvent || component.Props.Get(ical.PropRecurrenceID) != nil {
			continue
		}
		if value, _ := component.Props.Text(ical.PropUID); value == uid {
			return component
		}
	}
	return nil
}

func applyEdit(calendar *ical.Calendar, event *ical.Component, edit EventEdit, now time.Time, home *time.Location) {
	for name, value := range map[string]*string{
		ical.PropSummary: edit.Title, ical.PropDescription: edit.Description, ical.PropLocation: edit.Location,
	} {
		if value == nil {
			continue
		}
		if *value == "" && name != ical.PropSummary {
			event.Props.Del(name)
		} else {
			event.Props.SetText(name, *value)
		}
	}
	if !edit.Start.IsZero() {
		setEventTimes(event, edit.Start, edit.End, edit.AllDay, zoneFor(calendar, event, edit.Start, home))
	}
	sequence := 0
	if prop := event.Props.Get(ical.PropSequence); prop != nil {
		sequence, _ = prop.Int()
	}
	next := ical.NewProp(ical.PropSequence)
	next.Value = fmt.Sprint(sequence + 1)
	event.Props.Set(next)
	event.Props.SetDateTime(ical.PropDateTimeStamp, now.UTC())
	event.Props.SetDateTime(ical.PropLastModified, now.UTC())
}

func setEventTimes(event *ical.Component, start, end time.Time, allDay bool, zone *time.Location) {
	event.Props.Del(ical.PropDuration)
	if !allDay {
		event.Props.SetDateTime(ical.PropDateTimeStart, start.In(zone))
		event.Props.SetDateTime(ical.PropDateTimeEnd, end.In(zone))
		return
	}
	event.Props.SetDate(ical.PropDateTimeStart, start)
	// Horizon sends the selected final date with an inclusive end time.
	// CalDAV DATE values use an exclusive DTEND.
	if hour, minute, second := end.Clock(); hour != 0 || minute != 0 || second != 0 || end.Nanosecond() != 0 {
		end = end.AddDate(0, 0, 1)
	}
	event.Props.SetDate(ical.PropDateTimeEnd, end)
}

// SkipRepeat removes one repeat of an event from the server.
func (c *CalDAVClient) SkipRepeat(ctx context.Context, account Account, uid string, repeat time.Time, allDay bool) error {
	return c.changeSeries(ctx, account, uid, func(calendar *ical.Calendar, event *ical.Component) {
		skipped := ical.NewProp(ical.PropExceptionDates)
		if allDay {
			skipped.SetDate(repeat)
		} else {
			zone := ownZone(event)
			if zone == nil {
				zone = time.UTC
			}
			skipped.SetDateTime(repeat.In(zone))
		}
		event.Props.Add(skipped)
		dropRepeats(calendar, uid, func(at time.Time) bool { return at.Equal(repeat) }, repeat.Location())
	})
}

// EndRepeats gives an event a rule that stops before the given repeat.
func (c *CalDAVClient) EndRepeats(ctx context.Context, account Account, uid, rule string, repeat time.Time) error {
	return c.changeSeries(ctx, account, uid, func(calendar *ical.Calendar, event *ical.Component) {
		prop := ical.NewProp(ical.PropRecurrenceRule)
		prop.SetValueType(ical.ValueRecurrence)
		prop.Value = rule
		event.Props.Set(prop)
		dropRepeats(calendar, uid, func(at time.Time) bool { return !at.Before(repeat) }, repeat.Location())
	})
}

func (c *CalDAVClient) changeSeries(ctx context.Context, account Account, uid string, change func(*ical.Calendar, *ical.Component)) error {
	client, object, err := c.findEvent(ctx, account, uid)
	if err != nil {
		return err
	}
	event := masterEvent(object.Data, uid)
	if event == nil {
		return ErrEventNotFound
	}
	change(object.Data, event)
	applyEdit(object.Data, event, EventEdit{}, time.Now(), c.location)
	if _, err := client.PutCalendarObject(ctx, object.Path, object.Data, nil); err != nil {
		return fmt.Errorf("save event to calendar: %w", err)
	}
	return nil
}

// dropRepeats removes repeats that were changed on their own.
func dropRepeats(calendar *ical.Calendar, uid string, gone func(time.Time) bool, loc *time.Location) {
	calendar.Children = slices.DeleteFunc(calendar.Children, func(component *ical.Component) bool {
		at := component.Props.Get(ical.PropRecurrenceID)
		if value, _ := component.Props.Text(ical.PropUID); component.Name != ical.CompEvent || at == nil || value != uid {
			return false
		}
		when, err := at.DateTime(loc)
		return err == nil && gone(when)
	})
}
