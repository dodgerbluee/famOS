package api

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"
)

// A weekly chore that was missed waits for the rest of the week, and doing it
// late does not move its day.
func TestAWeeklyChoreWaitsUntilItIsDone(t *testing.T) {
	database, call := household(t)
	added := call("mom", "POST", "/api/family", `{"name":"Kit","role":"kid","color":"#ffffff"}`)
	expect(t, added, 201, "add kid")
	var kid struct{ ID string }
	json.Unmarshal(added.Body.Bytes(), &kid)
	expect(t, call("mom", "POST", "/api/chore-templates", `{"title":"Trash","recurrence":"weekly","rewardAmount":50,"assignedMembers":["`+kid.ID+`"]}`), 201, "add chore")
	now := time.Now().UTC()
	dueDay := now.AddDate(0, 0, -2)
	due := time.Date(dueDay.Year(), dueDay.Month(), dueDay.Day(), 23, 59, 59, 0, time.UTC)
	if _, err := database.Exec(`UPDATE task_items SET created_at = ?, due_date = ?`, now.AddDate(0, 0, -9).Format(time.RFC3339), due.Format(time.RFC3339)); err != nil {
		t.Fatal(err)
	}

	var task int64
	check := func(when, want string) {
		t.Helper()
		var list []struct {
			Tasks []struct {
				VikunjaTaskID int64
				Done          bool
			}
		}
		json.Unmarshal(call("mom", "GET", "/api/chore-templates", "").Body.Bytes(), &list)
		got := "gone"
		if len(list) == 1 {
			task, got = list[0].Tasks[0].VikunjaTaskID, fmt.Sprint(list[0].Tasks[0].Done)
		}
		var balance int
		var next string
		database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE member_id = ?`, kid.ID).Scan(&balance)
		database.QueryRow(`SELECT due_date FROM task_items`).Scan(&next)
		at, _ := time.Parse(time.RFC3339, next)
		if got = fmt.Sprintf("%s %d %s", got, balance, at.Format(time.DateOnly)); got != want {
			t.Fatalf("%s: got %q, want %q", when, got, want)
		}
	}
	was, next := due.Format(time.DateOnly), due.AddDate(0, 0, 7).Format(time.DateOnly)
	tap := func(what, body string) {
		t.Helper()
		expect(t, call("mom", "POST", fmt.Sprintf("/api/tasks/%d/%s", task, what), body), 200, what)
	}
	check("two days late", "false 0 "+was)
	tap("complete", `{}`)
	check("done late", "true 50 "+next)
	tap("uncomplete", `{}`)
	check("taken back", "false 0 "+was)
	tap("complete", `{"date":"`+was+`"}`)
	check("done from its own day", "gone 50 "+next) // It counts there, not today.
	tap("uncomplete", `{"date":"`+was+`"}`)
	check("taken back from its own day", "false 0 "+was)
}
