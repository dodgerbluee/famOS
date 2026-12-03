package api

import "time"

type holidayOption struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Icon    string `json:"icon"`
	Federal bool   `json:"federal"`
}

type holidayDefinition struct {
	holidayOption
	month   time.Month
	day     int
	weekday time.Weekday
	week    int
}

var holidayDefinitions = []holidayDefinition{
	{holidayOption: holidayOption{"new-year", "New Year's Day", "🎉", true}, month: time.January, day: 1},
	{holidayOption: holidayOption{"mlk-day", "Martin Luther King Jr. Day", "🕊️", true}, month: time.January, weekday: time.Monday, week: 3},
	{holidayOption: holidayOption{"presidents-day", "Presidents Day", "🇺🇸", true}, month: time.February, weekday: time.Monday, week: 3},
	{holidayOption: holidayOption{"memorial-day", "Memorial Day", "🌺", true}, month: time.May, weekday: time.Monday, week: -1},
	{holidayOption: holidayOption{"juneteenth", "Juneteenth", "⭐", true}, month: time.June, day: 19},
	{holidayOption: holidayOption{"july-fourth", "Independence Day", "🎆", true}, month: time.July, day: 4},
	{holidayOption: holidayOption{"labor-day", "Labor Day", "🛠️", true}, month: time.September, weekday: time.Monday, week: 1},
	{holidayOption: holidayOption{"columbus-day", "Columbus Day", "🧭", true}, month: time.October, weekday: time.Monday, week: 2},
	{holidayOption: holidayOption{"veterans-day", "Veterans Day", "🎖️", true}, month: time.November, day: 11},
	{holidayOption: holidayOption{"thanksgiving", "Thanksgiving", "🦃", true}, month: time.November, weekday: time.Thursday, week: 4},
	{holidayOption: holidayOption{"christmas", "Christmas Day", "🎄", true}, month: time.December, day: 25},
	{holidayOption: holidayOption{"halloween", "Halloween", "🎃", false}, month: time.October, day: 31},
}

func holidayOptions() []holidayOption {
	options := make([]holidayOption, 0, len(holidayDefinitions))
	for _, definition := range holidayDefinitions {
		options = append(options, definition.holidayOption)
	}
	return options
}

func holidayDefinitionFor(key string) (holidayDefinition, bool) {
	for _, definition := range holidayDefinitions {
		if definition.ID == key {
			return definition, true
		}
	}
	return holidayDefinition{}, false
}

func (holiday holidayDefinition) date(year int, loc *time.Location) (time.Time, bool) {
	if holiday.week < 0 {
		last := time.Date(year, holiday.month+1, 0, 0, 0, 0, 0, loc)
		back := (int(last.Weekday()) - int(holiday.weekday) + 7) % 7
		return last.AddDate(0, 0, -back), false
	}
	if holiday.week > 0 {
		first := time.Date(year, holiday.month, 1, 0, 0, 0, 0, loc)
		ahead := (int(holiday.weekday) - int(first.Weekday()) + 7) % 7
		return first.AddDate(0, 0, ahead+7*(holiday.week-1)), false
	}

	date := time.Date(year, holiday.month, holiday.day, 0, 0, 0, 0, loc)
	if holiday.Federal {
		switch date.Weekday() {
		case time.Saturday:
			return date.AddDate(0, 0, -1), true
		case time.Sunday:
			return date.AddDate(0, 0, 1), true
		}
	}
	return date, false
}

func holidayCountdown(key string, now time.Time, loc *time.Location) (Countdown, bool) {
	holiday, found := holidayDefinitionFor(key)
	if !found {
		return Countdown{}, false
	}
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)
	date, observed := holiday.date(today.Year(), loc)
	if date.Before(today) {
		date, observed = holiday.date(today.Year()+1, loc)
	}
	title := holiday.Label
	if observed {
		title += " (observed)"
	}
	return Countdown{
		ID: "holiday:" + key, Title: title, EventDate: date.Format("2006-01-02"),
		Category: "holiday", Icon: holiday.Icon, DaysAway: daysBetween(today, date), Automatic: true,
	}, true
}
