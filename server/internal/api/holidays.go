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
	// easter counts days from Easter Sunday.
	easter *int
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
	{holidayOption: holidayOption{"valentines-day", "Valentine's Day", "💝", false}, month: time.February, day: 14},
	{holidayOption: holidayOption{"st-patricks-day", "St. Patrick's Day", "🍀", false}, month: time.March, day: 17},
	{holidayOption: holidayOption{"good-friday", "Good Friday", "🕯️", false}, easter: days(-2)},
	{holidayOption: holidayOption{"easter", "Easter", "🐣", false}, easter: days(0)},
	{holidayOption: holidayOption{"easter-monday", "Easter Monday", "🐰", false}, easter: days(1)},
	{holidayOption: holidayOption{"mothers-day", "Mother's Day", "💐", false}, month: time.May, weekday: time.Sunday, week: 2},
	{holidayOption: holidayOption{"fathers-day", "Father's Day", "👔", false}, month: time.June, weekday: time.Sunday, week: 3},
	{holidayOption: holidayOption{"canada-day", "Canada Day", "🍁", false}, month: time.July, day: 1},
	{holidayOption: holidayOption{"christmas-eve", "Christmas Eve", "🎅", false}, month: time.December, day: 24},
	{holidayOption: holidayOption{"boxing-day", "Boxing Day", "🎁", false}, month: time.December, day: 26},
	{holidayOption: holidayOption{"new-years-eve", "New Year's Eve", "🥂", false}, month: time.December, day: 31},
	{holidayOption: holidayOption{"halloween", "Halloween", "🎃", false}, month: time.October, day: 31},
}

func days(count int) *int { return &count }

// easterSunday is the Gregorian computus (Meeus, Jones and Butcher).
func easterSunday(year int, loc *time.Location) time.Time {
	a, b, c := year%19, year/100, year%100
	h := (19*a + b - b/4 - (b-(b+8)/25+1)/3 + 15) % 30
	l := (32 + 2*(b%4) + 2*(c/4) - h - c%4) % 7
	m := (a + 11*h + 22*l) / 451
	n := h + l - 7*m + 114
	return time.Date(year, time.Month(n/31), n%31+1, 0, 0, 0, 0, loc)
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
	if holiday.easter != nil {
		return easterSunday(year, loc).AddDate(0, 0, *holiday.easter), false
	}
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
