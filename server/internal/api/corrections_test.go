package api

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestAdultsCanCorrectAPastChore(t *testing.T) {
	database, call := household(t)
	added := call("mom", "POST", "/api/family", `{"name":"Kit","role":"kid","color":"#ffffff"}`)
	expect(t, added, 201, "add kid")
	var kid struct{ ID string }
	json.Unmarshal(added.Body.Bytes(), &kid)
	expect(t, call("mom", "POST", "/api/chore-templates", `{"title":"Bed","recurrence":"daily","rewardAmount":50,"assignedMembers":["`+kid.ID+`"]}`), 201, "add chore")
	now := time.Now().UTC()
	// As if the chore had been there for a week.
	database.Exec(`UPDATE task_items SET created_at = ?`, now.AddDate(0, 0, -7).Format(time.RFC3339))
	day := now.AddDate(0, 0, -3).Format(time.DateOnly)

	state := func(date string) (task int64, done bool) {
		t.Helper()
		var list []struct {
			Tasks []struct {
				VikunjaTaskID int64
				Done          bool
			}
		}
		rec := call("mom", "GET", "/api/chore-templates?date="+date, "")
		if json.Unmarshal(rec.Body.Bytes(), &list); len(list) != 1 {
			t.Fatalf("%s: %s", date, rec.Body)
		}
		return list[0].Tasks[0].VikunjaTaskID, list[0].Tasks[0].Done
	}
	balance := func() (cents int) {
		database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE member_id = ?`, kid.ID).Scan(&cents)
		return cents
	}
	task, done := state(day)
	if done {
		t.Fatal("done before anyone ticked it")
	}
	change := func(who, what, date string) int {
		return call(who, "POST", fmt.Sprintf("/api/tasks/%d/%s", task, what), `{"date":"`+date+`"}`).Code
	}
	for _, who := range []string{"sam", "wall"} {
		if code := change(who, "complete", day); code != 403 {
			t.Errorf("%s corrected a past day: %d", who, code)
		}
	}
	for _, date := range []string{now.AddDate(0, 0, -30).Format(time.DateOnly), now.AddDate(0, 0, -10).Format(time.DateOnly), now.Format(time.DateOnly), "junk"} {
		if code := change("dad", "complete", date); code != 409 {
			t.Errorf("%s: %d", date, code)
		}
	}
	for range 2 { // The second changes nothing.
		if code := change("dad", "complete", day); code != 200 {
			t.Fatalf("correct: %d", code)
		}
	}
	if _, done = state(day); !done || balance() != 50 {
		t.Fatalf("done %v, balance %d", done, balance())
	}
	if _, done = state(now.Format(time.DateOnly)); done {
		t.Error("today was ticked too")
	}
	var completed int
	database.QueryRow(`SELECT completed FROM work_activity_daily WHERE member_id = ? AND date_key = ?`, kid.ID, day).Scan(&completed)
	if completed != 1 {
		t.Errorf("history counts %d", completed)
	}
	for range 2 {
		if code := change("dad", "uncomplete", day); code != 200 {
			t.Fatalf("take back: %d", code)
		}
	}
	if _, done = state(day); done || balance() != 0 {
		t.Fatalf("after taking back: done %v, balance %d", done, balance())
	}
}

// A weekly chore that was due yesterday: on today's list it counts for today, and
// only an adult can say that it was done yesterday.
func TestAChoreCountsForTheDayItIsCheckedOn(t *testing.T) {
	database, call := household(t)
	added := call("mom", "POST", "/api/family", `{"name":"Kit","role":"kid","color":"#ffffff"}`)
	expect(t, added, 201, "add kid")
	var kid struct{ ID string }
	json.Unmarshal(added.Body.Bytes(), &kid)
	expect(t, call("mom", "POST", "/api/chore-templates", `{"title":"Bins","recurrence":"weekly","rewardAmount":50,"assignedMembers":["`+kid.ID+`"]}`), 201, "add chore")
	now := time.Now().UTC()
	day := func(days int) string { return now.AddDate(0, 0, days).Format(time.DateOnly) }
	database.Exec(`UPDATE task_items SET created_at = ?, due_date = ?`, now.AddDate(0, 0, -20).Format(time.RFC3339), day(-1)+"T23:59:59Z")

	shown := func(date string) string {
		t.Helper()
		var list []struct{ Tasks []struct{ Done bool } }
		rec := call("mom", "GET", "/api/chore-templates?date="+date, "")
		if json.Unmarshal(rec.Body.Bytes(), &list); len(list) == 0 {
			return "gone"
		}
		return map[bool]string{true: "done", false: "open"}[list[0].Tasks[0].Done]
	}
	check := func(what, yesterday, today string, cents int) {
		t.Helper()
		var balance int
		database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE member_id = ?`, kid.ID).Scan(&balance)
		if a, b, next := shown(day(-1)), shown(day(0)), shown(day(6)); a != yesterday || b != today || next != "open" || balance != cents {
			t.Errorf("%s: yesterday %s, today %s, next week %s, balance %d", what, a, b, next, balance)
		}
	}
	var task int64
	database.QueryRow(`SELECT id FROM task_items`).Scan(&task)
	change := func(who, what, date string, want int) {
		t.Helper()
		expect(t, call(who, "POST", fmt.Sprintf("/api/tasks/%d/%s", task, what), `{"date":"`+date+`"}`), want, who+" "+what+" "+date)
	}

	check("before", "open", "open", 0)
	change("wall", "complete", day(-1), 403)
	change("wall", "complete", "", 200)
	check("done today", "open", "done", 50)
	change("dad", "complete", day(-1), 409) // It would pay twice.
	check("still done today", "open", "done", 50)
	change("wall", "uncomplete", "", 200)
	check("taken back", "open", "open", 0)
	change("mom", "complete", day(-1), 200)
	check("done yesterday", "done", "gone", 50)
	change("wall", "uncomplete", "", 409)
	change("wall", "uncomplete", day(-1), 403)
	check("kept", "done", "gone", 50)
	change("mom", "uncomplete", day(-1), 200)
	check("open again", "open", "open", 0)
}

func TestSharedNotes(t *testing.T) {
	_, call := household(t)
	made := call("wall", "POST", "/api/notes", `{"title":"Groceries","content":"Milk","shared":true}`)
	expect(t, made, 201, "share a note")
	var note FamilyNote
	json.Unmarshal(made.Body.Bytes(), &note)
	expect(t, call("dad", "POST", "/api/notes", `{"title":"Gift idea","content":"Bike"}`), 201, "private note")

	list := call("mom", "GET", "/api/notes", "").Body.String()
	if !strings.Contains(list, "Groceries") || strings.Contains(list, "Gift idea") {
		t.Fatal(list)
	}
	path := "/api/notes/" + note.ID
	expect(t, call("mom", "PUT", path, `{"title":"Groceries","content":"Milk, eggs","shared":true}`), 200, "edit a shared note")
	expect(t, call("mom", "PUT", path, `{"title":"Groceries","content":"Mine","shared":false}`), 403, "take a shared note")
	expect(t, call("sam", "DELETE", path, ""), 404, "kid deletes someone's note")
	if body := call("wall", "GET", "/api/notes", "").Body.String(); !strings.Contains(body, "Milk, eggs") {
		t.Fatal(body)
	}
	expect(t, call("dad", "DELETE", path, ""), 200, "adult removes a shared note")
}

func TestPausingATimerThatRang(t *testing.T) {
	database, call := household(t)
	made := call("mom", "POST", "/api/timers", `{"title":"Eggs","durationSeconds":60}`)
	expect(t, made, 201, "start")
	var timer struct{ ID string }
	json.Unmarshal(made.Body.Bytes(), &timer)
	database.Exec(`UPDATE family_timers SET ends_at = ?`, time.Now().UTC().Add(-time.Second).Format(time.RFC3339Nano))
	expect(t, call("mom", "PUT", "/api/timers/"+timer.ID, `{"action":"pause"}`), 200, "pause too late")
	var status string
	if database.QueryRow(`SELECT status FROM family_timers`).Scan(&status); status == "paused" {
		t.Error("a finished timer is stuck on paused")
	}
}

func TestATimerRunsUntilItsLastSecond(t *testing.T) {
	now := time.Now()
	for left, want := range map[time.Duration]int{900 * time.Millisecond: 1, time.Second: 1, 1500 * time.Millisecond: 2, 0: 0, -time.Hour: 0} {
		if got := secondsUntil(now.Add(left), now); got != want {
			t.Errorf("%v left: %d seconds, want %d", left, got, want)
		}
	}
}
