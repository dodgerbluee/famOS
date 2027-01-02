package api

import "testing"

func TestOneBirthdayIsOneCountdown(t *testing.T) {
	day := func(id, title, date, category, calendar string) Countdown {
		item := Countdown{ID: id, Title: title, EventDate: date, Category: category, Automatic: true}
		if calendar != "" {
			item.CalendarEventID = id
			item.Calendars = []CountdownCalendar{{Name: calendar}}
		}
		return item
	}
	got := mergeCountdowns([]Countdown{
		day("1", "Ada's 7th Birthday!", "2027-03-01", "birthday", "Family"),
		day("2", "Ada's birthday", "2027-03-01", "birthday", "Birthdays"),
		day("3", "Ada turns 7", "2027-03-01", "birthday", ""),
		day("4", "Happy Birthday Ada Smith", "2027-03-01", "birthday", "Family"),
		day("5", "Bo's birthday", "2027-03-01", "birthday", "Family"),
		day("6", "Ada's birthday", "2027-03-02", "birthday", "Party"),
		day("7", "Emma Smith birthday", "2027-04-01", "birthday", "Family"),
		day("8", "Emma Jones birthday", "2027-04-01", "birthday", "Family"),
		day("9", "Birthday", "2027-05-01", "birthday", "Family"),
		day("10", "Birthday", "2027-05-01", "birthday", "Work"),
		day("11", "Ada", "2027-03-01", "event", ""),
	})
	ids := ""
	for _, item := range got {
		ids += item.ID + " "
	}
	if ids != "3 5 6 7 8 9 10 11 " {
		t.Fatalf("kept %s", ids)
	}
	if calendars := got[0].Calendars; len(calendars) != 2 || calendars[0].Name != "Family" || calendars[1].Name != "Birthdays" {
		t.Fatalf("calendars: %+v", calendars)
	}

	nickname := []Countdown{day("1", "Addie's birthday", "2027-03-01", "birthday", "Family"), day("2", "Ada turns 7", "2027-03-01", "birthday", "")}
	nickname[0].people, nickname[1].people = []int{4}, []int{4}
	if got := mergeCountdowns(nickname); len(got) != 1 || got[0].ID != "2" {
		t.Fatalf("a nickname is the same person: %+v", got)
	}
	written := []Countdown{day("1", "Ada's birthday", "2027-03-01", "birthday", ""), day("2", "Ada's birthday party", "2027-03-01", "birthday", "")}
	written[0].Automatic, written[1].Automatic = false, false
	if got := mergeCountdowns(written); len(got) != 2 {
		t.Fatalf("two that someone wrote: %+v", got)
	}
}
