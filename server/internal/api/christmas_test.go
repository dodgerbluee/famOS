package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
)

func TestChristmasHousehold(t *testing.T) {
	router, database := buildTestRouter(t)
	session := func(family, role string) string {
		t.Helper()
		id := uuid.NewString()
		if _, err := database.Exec("INSERT OR IGNORE INTO families(id,name) VALUES(?, 'Test')", family); err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?, 'Test',?,'#888',?)", id, family, role, id); err != nil {
			t.Fatal(err)
		}
		kind := "user"
		if role == "kiosk" {
			kind = "kiosk"
		}
		token, err := auth.CreateSession(database, "test-secret", id, kind)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	request := func(token, method, path, body string, want int) string {
		t.Helper()
		req := httptest.NewRequest(method, "/api/christmas/"+path, strings.NewReader(body))
		req.AddCookie(&http.Cookie{Name: "session", Value: token})
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		if w.Code != want {
			t.Fatalf("%s %s: %d, expected %d: %.150s", method, path, w.Code, want, w.Body.String())
		}
		return strings.TrimSpace(w.Body.String())
	}
	admin, kiosk, kid, other := session("one", "admin"), session("one", "kiosk"), session("one", "kid"), session("two", "admin")
	const eve = "tasks/2026-12-24"
	request("", "GET", "art", "", 401)
	request("", "GET", eve, "", 401)
	request(kiosk, "PUT", "art", "{}", 403)
	request(kid, "DELETE", "art", "{}", 403)
	request(admin, "PUT", "art", `{"version":1,"room":"Den","eve":"https://invalid.test"}`, 400)
	img := "data:image/webp;base64," + base64.StdEncoding.EncodeToString([]byte("RIFF0000WEBPVP8 0000"))
	art, _ := json.Marshal(christmasArt{1, "Den", img, img, img, img})
	request(admin, "PUT", "art", string(art), 200)
	if request(kiosk, "GET", "art", "", 200) != string(art) || request(other, "GET", "art", "", 200) != "null" {
		t.Fatal("artwork scope")
	}
	request(other, "DELETE", "art", "", 200)
	if request(kid, "GET", "art", "", 200) != string(art) {
		t.Fatal("family should still see paintings")
	}
	request(admin, "DELETE", "art", "", 200)
	if request(admin, "GET", "art", "", 200) != "null" {
		t.Fatal("artwork retained after deletion")
	}
	request(admin, "GET", "tasks/2026-12-23", "", 400)
	request(kiosk, "PUT", eve, `{"title":" "}`, 400)
	request(kid, "PUT", eve, `{"id":"missing","done":true}`, 404)
	request(admin, "PUT", eve, `{"id":"stockings","done":true}`, 200)
	request(kiosk, "PUT", eve, `{"id":"cookies","done":true}`, 200)
	request(kid, "PUT", eve, `{"title":"Read together"}`, 200)
	var tasks []christmasTask
	if err := json.Unmarshal([]byte(request(admin, "GET", eve, "", 200)), &tasks); err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 4 || !tasks[0].Done || !tasks[1].Done || tasks[2].Done || tasks[3].Title != "Read together" {
		t.Fatalf("unexpected checklist %#v", tasks)
	}
	change := `{"done":true,"id":"` + tasks[3].ID + `"}`
	request(other, "PUT", eve, change, 404)
	request(admin, "PUT", eve, change, 200)
	for _, tc := range []struct{ user, date string }{{other, eve}, {admin, "tasks/2027-12-24"}, {kiosk, "tasks/2026-12-25"}} {
		list := request(tc.user, "GET", tc.date, "", 200)
		if strings.Contains(list, "Read together") || strings.Contains(list, `"done":true`) {
			t.Fatal("checklist leaked between families or dates")
		}
	}
}
