package api

import (
	"encoding/json"
	"fmt"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"strings"
	"testing"
	"time"
)

func TestParentsNeverSeeAdminInvites(t *testing.T) {
	database, as := household(t)
	givePassword(t, database, "mom", momsPassword)
	expect(t, as("mom", "POST", "/api/invites", `{"role":"admin","currentPassword":"moms-own-1"}`), 200, "admin invite")
	expect(t, as("mom", "POST", "/api/invites", `{"role":"kid"}`), 200, "kid invite")
	roles := func(who string) string {
		var list []struct{ Role string }
		json.Unmarshal(as(who, "GET", "/api/invites", "").Body.Bytes(), &list)
		return fmt.Sprint(list)
	}
	if got := roles("dad"); got != "[{kid}]" {
		t.Fatalf("a parent sees %s", got)
	}
	if got := roles("mom"); !strings.Contains(got, "admin") {
		t.Fatalf("an admin sees %s", got)
	}
	var id string
	database.QueryRow(`SELECT id FROM invite_links WHERE role = 'admin'`).Scan(&id)
	as("dad", "DELETE", "/api/invites/"+id, "")
	if got := roles("mom"); !strings.Contains(got, "admin") {
		t.Fatal("a parent cancelled an admin's invite")
	}
	// Removing the person who used an invite does not open it again.
	database.Exec(`UPDATE invite_links SET used_at = CURRENT_TIMESTAMP, used_by = NULL WHERE role = 'kid'`)
	if got := roles("dad"); got != "[]" {
		t.Fatalf("a used invite is listed: %s", got)
	}
	expect(t, as("dad", "GET", "/api/admin/oauth-providers", ""), 403, "a parent reading sign-in providers")
	expect(t, as("dad", "POST", "/api/admin/oauth-providers", `{}`), 403, "a parent adding a sign-in provider")
	expect(t, as("mom", "GET", "/api/admin/oauth-providers", ""), 200, "an admin reading sign-in providers")
}

func TestASpentAwardCannotBeDeleted(t *testing.T) {
	database, as := household(t)
	expect(t, as("mom", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":1250,"type":"earn","reason":"Lawn"}`), 201, "award")
	expect(t, as("mom", "POST", "/api/sanders-cash/transactions", `{"accountId":"acc-sam","amount":-1000,"type":"spend","reason":"Book"}`), 201, "spend")
	var award, spend string
	database.QueryRow(`SELECT id FROM sanders_cash_transactions WHERE amount > 0`).Scan(&award)
	database.QueryRow(`SELECT id FROM sanders_cash_transactions WHERE amount < 0`).Scan(&spend)
	expect(t, as("mom", "DELETE", "/api/sanders-cash/transactions/"+award, ""), 400, "delete a spent award")
	expect(t, as("mom", "DELETE", "/api/sanders-cash/transactions/"+spend, ""), 200, "delete the spending")
	expect(t, as("mom", "DELETE", "/api/sanders-cash/transactions/"+award, ""), 200, "delete the award")
	long := strings.Repeat("x", 300)
	expect(t, as("mom", "POST", "/api/sanders-cash/quick-award/sam", `{"amount":100,"reason":"`+long+`"}`), 400, "endless reason")
	expect(t, as("mom", "POST", "/api/rewards", `{"name":"Ice cream","cost":100,"imageUrl":"javascript:alert(1)"}`), 400, "a script as a picture")
	expect(t, as("mom", "POST", "/api/rewards", `{"name":"Ice cream","cost":100,"category":"`+long+`"}`), 400, "endless category")
	expect(t, as("mom", "PUT", "/api/settings", `{"location_lat":"banana"}`), 400, "latitude")
	expect(t, as("mom", "PUT", "/api/settings", `{"location_lat":"41.9","location_lon":"-87.6"}`), 200, "location")
}

func TestAKidTakesARequestBack(t *testing.T) {
	database, as := household(t)
	database.Exec(`UPDATE sanders_cash_accounts SET balance = 1000; INSERT INTO rewards (id, name, cost) VALUES ('ice', 'Ice cream', 800)`)
	expect(t, as("sam", "POST", "/api/rewards/redeem", `{"rewardId":"ice","memberId":"sam"}`), 201, "ask")
	var id string
	database.QueryRow(`SELECT id FROM redemptions`).Scan(&id)
	expect(t, as("robin", "DELETE", "/api/rewards/redemptions/"+id, ""), 404, "someone else's request")
	expect(t, as("sam", "DELETE", "/api/rewards/redemptions/"+id, ""), 200, "take it back")
	expect(t, as("sam", "DELETE", "/api/rewards/redemptions/"+id, ""), 404, "take it back twice")
	expect(t, as("sam", "POST", "/api/rewards/redeem", `{"rewardId":"ice","memberId":"sam"}`), 201, "ask again")
	expect(t, as("sam", "DELETE", "/api/rewards/redemptions/"+oneID(database), ""), 200, "clear")
	expect(t, as("wall", "POST", "/api/rewards/redeem", `{"rewardId":"ice","memberId":"sam"}`), 201, "ask on the wall")
	expect(t, as("robin", "DELETE", "/api/rewards/redemptions/"+oneID(database), ""), 404, "someone else's request")
	expect(t, as("wall", "DELETE", "/api/rewards/redemptions/"+oneID(database), ""), 200, "take it back on the wall")
	expect(t, as("sam", "POST", "/api/rewards/redeem", `{"rewardId":"ice","memberId":"sam"}`), 201, "ask on a phone")
	expect(t, as("wall", "DELETE", "/api/rewards/redemptions/"+oneID(database), ""), 404, "the wall did not ask for this one")
}

func oneID(database *db.DB) (id string) {
	database.QueryRow(`SELECT id FROM redemptions LIMIT 1`).Scan(&id)
	return id
}

func TestAnEventLastsAYearAtMost(t *testing.T) {
	database, as := household(t)
	database.Exec(`INSERT INTO calendar_sources (id, name, type, url, color, active) VALUES ('home', 'Home', 'local', '', '#fff', 1)`)
	expect(t, as("mom", "POST", "/api/calendar/events", `{"sourceId":"home","title":"Trip","startAt":"2027-01-01T10:00","endAt":"2199-01-02T10:00"}`), 400, "a mistyped year")
	expect(t, as("mom", "POST", "/api/calendar/events", `{"sourceId":"home","title":"Abroad","startAt":"2027-01-01T10:00","endAt":"2028-01-01T10:00"}`), 201, "a year abroad")
}

func TestHolidaysThatMove(t *testing.T) {
	for year, want := range map[int]string{2024: "2024-03-31", 2025: "2025-04-20", 2026: "2026-04-05", 2027: "2027-03-28", 2038: "2038-04-25"} {
		if got := easterSunday(year, time.UTC).Format(time.DateOnly); got != want {
			t.Errorf("Easter %d is %s, want %s", year, got, want)
		}
	}
	now := time.Date(2027, 3, 1, 9, 0, 0, 0, time.UTC)
	for key, want := range map[string]string{"good-friday": "2027-03-26", "easter-monday": "2027-03-29", "mothers-day": "2027-05-09", "fathers-day": "2027-06-20", "valentines-day": "2028-02-14"} {
		if day, ok := holidayCountdown(key, now, time.UTC); !ok || day.EventDate != want {
			t.Errorf("%s is %s, want %s", key, day.EventDate, want)
		}
	}
	_, as := household(t)
	expect(t, as("mom", "PUT", "/api/countdowns/preferences/holidays", `{"enabled":["blursday"]}`), 400, "unknown holiday")
}
