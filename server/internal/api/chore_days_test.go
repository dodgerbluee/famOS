package api

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestChoreDaysHistoryAndSpentRewards(t *testing.T) {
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
	chore := func(title, days string) (id string) {
		var made struct{ ID string }
		json.Unmarshal(as("POST", "/api/chore-templates", fmt.Sprintf(`{"title":%q,"recurrence":"daily","weekdays":%q,"rewardAmount":50,"assignedMembers":[%q]}`, title, days, kid.ID), 201, title).Body.Bytes(), &made)
		return made.ID
	}
	board := func(date string) (titles string, tasks map[string]int64) {
		var list []struct {
			Title string
			Tasks []struct{ VikunjaTaskID int64 }
		}
		json.Unmarshal(as("GET", "/api/chore-templates?date="+date, "", 200, "board").Body.Bytes(), &list)
		tasks = map[string]int64{}
		for _, one := range list {
			titles += one.Title + ";"
			tasks[one.Title] = one.Tasks[0].VikunjaTaskID
		}
		return titles, tasks
	}

	now := time.Now().UTC()
	tomorrow := now.AddDate(0, 0, 1)
	chore("Bed", "")
	chore("Tomorrow", fmt.Sprint(int(tomorrow.Weekday())))
	extra := chore("Extra", "")
	if titles, _ := board(""); titles != "Bed;Extra;" {
		t.Fatalf("today: %s", titles)
	}
	if titles, _ := board(tomorrow.Format(time.DateOnly)); titles != "Bed;Tomorrow;Extra;" {
		t.Fatalf("tomorrow: %s", titles)
	}
	as("POST", "/api/chore-templates", fmt.Sprintf(`{"title":"X","recurrence":"daily","weekdays":"9","assignedMembers":[%q]}`, kid.ID), 400, "a day that does not exist")

	activity := func() (total, completed int) {
		as("GET", "/api/activity?days=7", "", 200, "activity")
		database.QueryRow(`SELECT total, completed FROM work_activity_daily WHERE member_id = ? AND date_key = ?`, kid.ID, now.Format(time.DateOnly)).Scan(&total, &completed)
		return total, completed
	}
	if total, _ := activity(); total != 2 {
		t.Fatalf("today counts %d chores", total)
	}
	as("DELETE", "/api/chore-templates/"+extra, "", 200, "remove a chore")
	_, tasks := board("")
	bed := fmt.Sprintf("/api/tasks/%d", tasks["Bed"])
	as("POST", bed+"/complete", `{}`, 200, "check off")
	if total, completed := activity(); total != 1 || completed != 1 {
		t.Fatalf("after removing a chore and finishing the rest: %d of %d", completed, total)
	}

	var account string
	database.QueryRow(`SELECT id FROM sanders_cash_accounts WHERE member_id = ?`, kid.ID).Scan(&account)
	as("POST", "/api/sanders-cash/transactions", fmt.Sprintf(`{"accountId":%q,"amount":-30,"type":"spend","reason":"Gum"}`, account), 201, "spend")
	if body := as("POST", bed+"/uncomplete", `{}`, 409, "uncheck a spent chore").Body.String(); !strings.Contains(body, "already spent") {
		t.Fatal(body)
	}
	if total, completed := activity(); total != 1 || completed != 1 {
		t.Fatalf("a refused uncheck changed the day: %d of %d", completed, total)
	}
}
