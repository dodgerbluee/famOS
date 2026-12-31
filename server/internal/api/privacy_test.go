package api

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestServiceAddressesStayWithTheAdults(t *testing.T) {
	database, call := household(t)
	database.Exec(`INSERT INTO calendar_sources (id, name, type, url, username, color) VALUES ('c', 'Work', 'ics_url', 'https://example.com/private-abc.ics', 'mom@example.com', '#fff')`)
	expect(t, call("mom", "PUT", "/api/settings", `{"frigate_url":"http://10.0.0.5:5000","screensaver_timeout":"300"}`), 200, "save settings")
	for who, sees := range map[string]bool{"mom": true, "dad": true, "sam": false, "wall": false} {
		for _, path := range []string{"/api/settings", "/api/dashboard"} {
			body := call(who, "GET", path, "").Body.String()
			if strings.Contains(body, "10.0.0.5") != sees || !strings.Contains(body, `"screensaver_timeout":"300"`) {
				t.Errorf("%s reading %s: %s", who, path, body)
			}
		}
		sources := call(who, "GET", "/api/calendar/sources", "").Body.String()
		if who == "sam" && (strings.Contains(sources, "private-abc") || strings.Contains(sources, "mom@")) {
			t.Errorf("%s sees the private calendar link: %s", who, sources)
		}
	}
}

func TestDisplayChoices(t *testing.T) {
	_, call := household(t)
	read := func() (c struct{ Units, Clock, WeekStart, CurrencySymbol string }) {
		json.Unmarshal(call("wall", "GET", "/api/config", "").Body.Bytes(), &c)
		return c
	}
	if got := read(); got.Units != "imperial" || got.Clock != "12" || got.WeekStart != "sunday" || got.CurrencySymbol != "$" {
		t.Fatalf("defaults: %+v", got)
	}
	expect(t, call("mom", "PUT", "/api/settings", `{"display_units":"metric","display_clock":"24","display_week_start":"monday","display_currency_symbol":"€"}`), 200, "save")
	if got := read(); got.Units != "metric" || got.Clock != "24" || got.WeekStart != "monday" || got.CurrencySymbol != "€" {
		t.Fatalf("saved: %+v", got)
	}
	for _, bad := range []string{`{"display_units":"kelvin"}`, `{"display_timezone":"Mars/Base"}`, `{"display_currency_symbol":"dollars"}`} {
		expect(t, call("mom", "PUT", "/api/settings", bad), 400, bad)
	}
	refusal := call("mom", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":100,"type":"spend","reason":"Toy"}`)
	if !strings.Contains(refusal.Body.String(), "€0.00") {
		t.Fatalf("money in messages: %s", refusal.Body)
	}
}

func TestKioskThatMadeThingsCanBeRemoved(t *testing.T) {
	database, call := household(t)
	expect(t, call("wall", "POST", "/api/timers", `{"title":"Pasta","durationSeconds":600}`), 201, "timer on the wall")
	expect(t, call("wall", "POST", "/api/countdowns", `{"title":"Trip","eventDate":"2099-06-04","category":"event"}`), 201, "countdown on the wall")
	expect(t, call("mom", "DELETE", "/api/kiosks/wall", ""), 200, "remove the wall screen")
	var kept int
	database.QueryRow(`SELECT (SELECT COUNT(*) FROM family_timers WHERE created_by = 'mom') + (SELECT COUNT(*) FROM family_countdowns WHERE created_by = 'mom')`).Scan(&kept)
	if kept != 2 {
		t.Fatalf("%d of the 2 things made on it were kept", kept)
	}
	expect(t, call("mom", "POST", "/api/countdowns", `{"title":"Past","eventDate":"2020-01-01","category":"event"}`), 400, "a countdown to the past")
}

func TestSecondDeviceCannotOverwriteANote(t *testing.T) {
	_, call := household(t)
	var note FamilyNote
	read := func(body []byte) { t.Helper(); json.Unmarshal(body, &note) }
	created := call("mom", "POST", "/api/notes", `{"title":"List","content":"eggs"}`)
	expect(t, created, 201, "create")
	read(created.Body.Bytes())
	stale := note.UpdatedAt
	save := func(content, version string) int {
		body, _ := json.Marshal(map[string]string{"title": "List", "content": content, "updatedAt": version})
		rec := call("mom", "PUT", "/api/notes/"+note.ID, string(body))
		if rec.Code == 200 {
			read(rec.Body.Bytes())
		}
		return rec.Code
	}
	if code := save("eggs, milk", stale); code != 200 || note.Content != "eggs, milk" {
		t.Fatalf("first device: %d %+v", code, note)
	}
	if code := save("bread", stale); code != 409 {
		t.Fatalf("second device: %d", code)
	}
	if code := save("eggs, milk, bread", note.UpdatedAt); code != 200 {
		t.Fatalf("after reading the newest: %d", code)
	}
}

func TestEditingCashKeepsTheRules(t *testing.T) {
	database, call := household(t)
	entry := func(body string) string {
		t.Helper()
		var made struct{ ID string }
		rec := call("mom", "POST", "/api/sanders-cash/transactions", body)
		expect(t, rec, 201, "add an entry")
		json.Unmarshal(rec.Body.Bytes(), &made)
		return "/api/sanders-cash/transactions/" + made.ID
	}
	earned := entry(`{"accountId":"acc-sam","amount":1000,"type":"earn","reason":"Birthday"}`)
	spent := entry(`{"accountId":"acc-sam","amount":400,"type":"spend","reason":"Toy"}`)
	expect(t, call("mom", "PUT", earned, `{"amount":-1000}`), 400, "turn an award negative")
	expect(t, call("mom", "PUT", earned, `{"amount":300}`), 400, "leave less than was spent")
	expect(t, call("mom", "PUT", spent, `{"amount":600}`), 200, "raise what was spent")
	var balance int
	database.QueryRow(`SELECT balance FROM sanders_cash_accounts WHERE id = 'acc-sam'`).Scan(&balance)
	if balance != 400 {
		t.Fatalf("balance %d, want 400", balance)
	}
}

func TestPasswordRules(t *testing.T) {
	database, call := household(t)
	givePassword(t, database, "mom", momsPassword)
	set := func(who, password string) int {
		body, _ := json.Marshal(map[string]string{"username": who, "password": password, "currentPassword": momsPassword})
		return call("mom", "PUT", "/api/family/"+who, string(body)).Code
	}
	for _, test := range []struct {
		who, password string
		want          int
	}{{"sam", "abc", 400}, {"sam", "abcd", 200}, {"dad", "abcd", 400}, {"dad", "abcd-efgh", 400}, {"dad", "abcd-efgh-", 200}, {"dad", strings.Repeat("x", 201), 400}} {
		if got := set(test.who, test.password); got != test.want {
			t.Errorf("%s with %d characters: %d, want %d", test.who, len(test.password), got, test.want)
		}
	}
}
