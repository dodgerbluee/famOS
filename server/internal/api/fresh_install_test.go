package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// A new household has no Vikunja and no calendar account, yet chores, tasks and
// the calendar all have to work.
func TestEverythingWorksOnAFreshInstall(t *testing.T) {
	router, database := buildTestRouter(t)
	admin := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	as := func(method, path, body string, want int, what string) *httptest.ResponseRecorder {
		t.Helper()
		rec := send(router, method, path, body, admin)
		expect(t, rec, want, what)
		return rec
	}
	var kid struct{ ID string }
	json.Unmarshal(as("POST", "/api/family", `{"name":"Sam","role":"kid","color":"#fff"}`, 201, "add a kid").Body.Bytes(), &kid)

	as("POST", "/api/chore-templates", fmt.Sprintf(`{"title":"Make bed","recurrence":"daily","rewardAmount":50,"assignedMembers":[%q]}`, kid.ID), 201, "add a chore")
	type board []struct {
		Tasks []struct {
			ID   int64 `json:"vikunjaTaskId"`
			Done bool  `json:"done"`
		} `json:"tasks"`
	}
	chores := func() board {
		t.Helper()
		var b board
		json.Unmarshal(as("GET", "/api/chore-templates", "", 200, "list chores").Body.Bytes(), &b)
		if len(b) != 1 || len(b[0].Tasks) != 1 {
			t.Fatalf("chores: %+v", b)
		}
		return b
	}
	balance := func() (cents int) {
		database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE member_id = ?`, kid.ID).Scan(&cents)
		return cents
	}
	task := fmt.Sprintf("/api/tasks/%d", chores()[0].Tasks[0].ID)
	as("POST", task+"/complete", `{}`, 200, "check off")
	if !chores()[0].Tasks[0].Done || balance() != 50 {
		t.Fatalf("after checking off: %+v, balance %d", chores(), balance())
	}
	as("POST", task+"/uncomplete", `{}`, 200, "undo")
	if chores()[0].Tasks[0].Done || balance() != 0 {
		t.Fatalf("after undoing: %+v, balance %d", chores(), balance())
	}

	as("POST", "/api/tasks", `{"title":"Buy milk"}`, 201, "add a task")
	if list := as("GET", "/api/tasks", "", 200, "list tasks").Body.String(); !strings.Contains(list, "Buy milk") {
		t.Fatalf("tasks: %s", list)
	}

	var sources []struct{ ID, Type string }
	json.Unmarshal(as("GET", "/api/calendar/sources", "", 200, "list calendars").Body.Bytes(), &sources)
	if len(sources) != 1 || sources[0].Type != "local" {
		t.Fatalf("calendars: %+v", sources)
	}
	day := func(days int) string { return time.Now().UTC().AddDate(0, 0, days).Format(time.DateOnly) }
	var event struct{ ID string }
	json.Unmarshal(as("POST", "/api/calendar/events", fmt.Sprintf(`{"sourceId":%q,"title":"Swim","startAt":"%sT16:00","endAt":"%sT17:00","repeat":"weekly"}`, sources[0].ID, day(1), day(1)), 201, "add an event").Body.Bytes(), &event)
	starts := func() (got []string) {
		var events []struct {
			StartAt  string
			Editable bool
		}
		json.Unmarshal(as("GET", fmt.Sprintf("/api/calendar/events?start=%s&end=%s", day(0), day(20)), "", 200, "list events").Body.Bytes(), &events)
		for _, e := range events {
			if !e.Editable {
				t.Fatal("an event kept here cannot be changed")
			}
			got = append(got, e.StartAt[:16])
		}
		return got
	}
	want := func(what string, days ...string) {
		t.Helper()
		if got := strings.Join(starts(), " "); got != strings.Join(days, " ") {
			t.Fatalf("%s: %s, want %s", what, got, strings.Join(days, " "))
		}
	}
	want("weekly event", day(1)+"T16:00", day(8)+"T16:00", day(15)+"T16:00")
	as("PUT", "/api/calendar/events/"+event.ID, fmt.Sprintf(`{"startAt":"%sT18:00","endAt":"%sT19:00","shownStart":"%sT16:00:00Z"}`, day(9), day(9), day(8)), 200, "move the second one a day")
	want("moved series", day(2)+"T18:00", day(9)+"T18:00", day(16)+"T18:00")
	as("DELETE", "/api/calendar/events/"+event.ID, "", 200, "delete")
	want("deleted series")
}

// The calendar lists each repeat under its own address. One can be changed or
// removed without touching the others.
func TestOneRepeatOfASeries(t *testing.T) {
	router, database := buildTestRouter(t)
	admin := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	as := func(method, path, body string, want int, what string) string {
		t.Helper()
		rec := send(router, method, path, body, admin)
		expect(t, rec, want, what)
		return rec.Body.String()
	}
	var source string
	database.QueryRow(`SELECT id FROM calendar_sources`).Scan(&source)
	type event struct{ ID, Title, StartAt string }
	list := func() (events []event) {
		json.Unmarshal([]byte(as("GET", "/api/calendar/events?start=2027-01-01&end=2027-12-31", "", 200, "list")), &events)
		return events
	}
	want := func(what string, days ...string) {
		t.Helper()
		var got []string
		for _, e := range list() {
			got = append(got, e.StartAt[5:10]+" "+e.Title)
		}
		if strings.Join(got, ", ") != strings.Join(days, ", ") {
			t.Fatalf("%s: %v, want %v", what, got, days)
		}
	}
	add := func(title, start, end string, rest string) {
		t.Helper()
		as("POST", "/api/calendar/events", fmt.Sprintf(`{"sourceId":%q,"title":%q,"startAt":%q,"endAt":%q,%s}`, source, title, start, end, rest), 201, "add "+title)
	}

	add("Swim", "2027-01-04T18:00", "2027-01-04T19:00", `"repeat":"weekly","repeatUntil":"2027-02-01"`)
	want("until a day", "01-04 Swim", "01-11 Swim", "01-18 Swim", "01-25 Swim", "02-01 Swim")
	as("DELETE", "/api/calendar/events/"+list()[1].ID+"?repeats=one", "", 200, "skip one")
	want("one skipped", "01-04 Swim", "01-18 Swim", "01-25 Swim", "02-01 Swim")
	as("PUT", "/api/calendar/events/"+list()[1].ID+"?repeats=one", `{"title":"Swim meet","startAt":"2027-01-19T09:00","endAt":"2027-01-19T12:00"}`, 200, "change one")
	gone := "/api/calendar/events/" + strings.Split(list()[0].ID, "/")[0]
	const again = `{"title":"Swim twice","startAt":"2027-01-19T09:00","endAt":"2027-01-19T12:00"}`
	as("PUT", gone+"/20270118T180000Z?repeats=one", again, 409, "change the same one on a second screen")
	as("PUT", gone+"/20270119T180000Z?repeats=one", again, 409, "change one that never was")
	as("DELETE", gone+"/20270118T180000Z?repeats=one", "", 409, "remove one that is gone")
	want("one changed", "01-04 Swim", "01-19 Swim meet", "01-25 Swim", "02-01 Swim")
	shown := list()[2]
	as("PUT", "/api/calendar/events/"+shown.ID, fmt.Sprintf(`{"startAt":"2027-01-26T18:00","endAt":"2027-01-26T19:00","shownStart":%q}`, shown.StartAt), 200, "move all")
	want("all moved, skipped ones stay away", "01-05 Swim", "01-19 Swim meet", "01-26 Swim", "02-02 Swim")
	as("DELETE", "/api/calendar/events/"+list()[2].ID+"?repeats=following", "", 200, "stop")
	want("stopped", "01-05 Swim", "01-19 Swim meet")
	as("DELETE", "/api/calendar/events/"+list()[0].ID, "", 200, "delete every one")
	want("the changed one went too")

	add("Piano", "2027-01-04T18:00", "2027-01-04T19:00", `"repeat":"weekly","repeatUntil":"2027-02-01"`)
	as("PUT", "/api/calendar/events/"+list()[3].ID+"?repeats=one", `{"title":"Recital","startAt":"2027-01-26T09:00","endAt":"2027-01-26T12:00"}`, 200, "change a later one")
	as("DELETE", "/api/calendar/events/"+list()[1].ID+"?repeats=following", "", 200, "this and later")
	want("a later changed one went too", "01-04 Piano")
	as("DELETE", "/api/calendar/events/"+list()[0].ID, "", 200, "delete")

	add("Camp", "2027-03-01T00:00", "2027-03-01T23:59", `"allDay":true,"repeat":"daily","repeatUntil":"2027-03-04"`)
	as("DELETE", "/api/calendar/events/"+list()[1].ID+"?repeats=one", "", 200, "skip an all-day one")
	want("all day", "03-01 Camp", "03-03 Camp", "03-04 Camp")
	as("DELETE", "/api/calendar/events/"+list()[0].ID, "", 200, "delete all")

	add("Rent", "2027-01-31T08:00", "2027-01-31T09:00", `"repeat":"monthly","repeatUntil":"2027-04-30"`)
	want("the 31st in short months", "01-31 Rent", "02-28 Rent", "03-31 Rent", "04-30 Rent")
	as("DELETE", "/api/calendar/events/"+list()[0].ID+"?repeats=following", "", 200, "stop from the first")
	want("nothing left")

	change := func(e event, body string, code int, what string) {
		t.Helper()
		as("PUT", "/api/calendar/events/"+e.ID, fmt.Sprintf(`{"shownStart":%q,%s}`, e.StartAt, body), code, what)
	}
	add("Bus", "2027-05-03T07:00", "2027-05-03T07:30", `"repeat":"weekdays","repeatUntil":"2027-05-07"`)
	want("school days", "05-03 Bus", "05-04 Bus", "05-05 Bus", "05-06 Bus", "05-07 Bus")
	change(list()[0], `"startAt":"2027-05-04T07:00","endAt":"2027-05-04T07:30"`, 400, "move school days by one day")
	change(list()[4], `"startAt":"2027-05-07T08:00","endAt":"2027-05-07T08:30"`, 200, "another time")
	want("another time keeps every day", "05-03 Bus", "05-04 Bus", "05-05 Bus", "05-06 Bus", "05-07 Bus")
	change(list()[0], `"repeat":"weekly","repeatUntil":"2027-05-01"`, 400, "a last day before the first")
	change(list()[0], `"repeat":"weekly","repeatUntil":"2027-05-17"`, 200, "weekly from now on")
	want("weekly", "05-03 Bus", "05-10 Bus", "05-17 Bus")
	change(list()[1], `"startAt":"2027-05-10T08:00","endAt":"2027-05-10T08:30","repeat":""`, 200, "stop repeating")
	want("only the one that was open", "05-10 Bus")
	as("PUT", "/api/calendar/events/"+list()[0].ID, `{"repeat":"daily","repeatUntil":"2027-05-12"}`, 200, "repeat a single event")
	want("daily", "05-10 Bus", "05-11 Bus", "05-12 Bus")

	as("GET", "/api/calendar/events?start=2027-01-01&end=2047-01-01", "", 400, "twenty years at once")
}

func TestChoreStartsOnItsDay(t *testing.T) {
	router, database := buildTestRouter(t)
	admin := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	var kid struct{ ID string }
	json.Unmarshal(send(router, "POST", "/api/family", `{"name":"Sam","role":"kid","color":"#fff"}`, admin).Body.Bytes(), &kid)
	today := time.Now()
	due := func() (due string) {
		database.QueryRow(`SELECT due_date FROM task_items WHERE title = 'Bins'`).Scan(&due)
		return due
	}
	body := func(day time.Time) string {
		return fmt.Sprintf(`{"title":"Bins","recurrence":"weekly","assignedMembers":[%q],"firstDay":%q}`, kid.ID, day.Format(time.DateOnly))
	}
	expect(t, send(router, "POST", "/api/chore-templates", body(today.AddDate(0, 0, -2)), admin), 400, "a day in the past")
	rec := send(router, "POST", "/api/chore-templates", body(today.AddDate(0, 0, 3)), admin)
	expect(t, rec, 201, "add")
	var chore struct{ ID string }
	json.Unmarshal(rec.Body.Bytes(), &chore)
	if want := today.AddDate(0, 0, 3).Format(time.DateOnly); !strings.HasPrefix(due(), want) {
		t.Fatalf("first due %s, want %s", due(), want)
	}
	expect(t, send(router, "PUT", "/api/chore-templates/"+chore.ID, body(today.AddDate(0, 0, 5)), admin), 200, "another weekday")
	if want := today.AddDate(0, 0, 5).Format(time.DateOnly); !strings.HasPrefix(due(), want) {
		t.Fatalf("moved to %s, want %s", due(), want)
	}
}

func TestLeapDaysAndTaskRepeats(t *testing.T) {
	router, database := buildTestRouter(t)
	admin := sessionOf(send(router, "POST", "/api/setup", `{"familyName":"Test","name":"Mom","username":"mom","password":"long-enough"}`, ""))
	var source string
	database.QueryRow(`SELECT id FROM calendar_sources`).Scan(&source)
	expect(t, send(router, "POST", "/api/calendar/events", fmt.Sprintf(`{"sourceId":%q,"title":"Leap","startAt":"2028-02-29T09:00","endAt":"2028-02-29T10:00","repeat":"yearly"}`, source), admin), 201, "leap day")
	for day, next := range map[string]string{"2028-02-29": "2028-03-01", "2029-02-28": "2029-03-01", "2032-02-29": "2032-03-01"} {
		if list := send(router, "GET", "/api/calendar/events?start="+day+"&end="+next, "", admin).Body.String(); strings.Count(list, `"title":"Leap"`) != 1 {
			t.Errorf("%s: %s", day, list)
		}
	}

	expect(t, send(router, "POST", "/api/tasks", `{"title":"Water plants","dueDate":"2027-01-10","repeat":"weekly"}`, admin), 201, "add a task")
	repeat := func() (id int64, repeat string) {
		var tasks []struct {
			ID     int64
			Repeat string
		}
		json.Unmarshal(send(router, "GET", "/api/tasks", "", admin).Body.Bytes(), &tasks)
		return tasks[0].ID, tasks[0].Repeat
	}
	id, _ := repeat()
	for _, want := range []string{"biweekly", "monthly", "none", "daily"} {
		expect(t, send(router, "PUT", fmt.Sprintf("/api/tasks/%d", id), fmt.Sprintf(`{"title":"Water plants","repeat":%q}`, want), admin), 200, want)
		if _, got := repeat(); got != want {
			t.Fatalf("repeats %s, want %s", got, want)
		}
	}
	expect(t, send(router, "PUT", fmt.Sprintf("/api/tasks/%d", id), `{"title":"Water plants","repeat":"sometimes"}`, admin), 400, "unknown repeat")
	expect(t, send(router, "PUT", fmt.Sprintf("/api/tasks/%d", id), `{"title":"`+strings.Repeat("x", 300)+`"}`, admin), 400, "endless title")
}
