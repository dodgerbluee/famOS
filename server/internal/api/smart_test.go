package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
)

func TestSmartAccessAndConnection(t *testing.T) {
	router, database := buildTestRouter(t)
	session := func(role, kind string) string {
		family, id := uuid.NewString(), uuid.NewString()
		if _, err := database.Exec("INSERT INTO families(id,name) VALUES(?, 'Test')", family); err != nil {
			t.Fatal(err)
		}
		if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?, 'Test',?,'#888',?)", id, family, role, id); err != nil {
			t.Fatal(err)
		}
		token, err := auth.CreateSession(database, "test-secret", id, kind)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	request := func(token, method, path, body string, want int) string {
		t.Helper()
		r := httptest.NewRequest(method, "/api/smart/"+path, strings.NewReader(body))
		r.AddCookie(&http.Cookie{Name: "session", Value: token})
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s %s: %d, expected %d: %s", method, path, w.Code, want, w.Body)
		}
		return w.Body.String()
	}
	request("", "GET", "settings", "", 401)
	for _, token := range []string{session("admin", "kiosk"), session("parent", "user"), session("kid", "user")} {
		for _, route := range []string{"GET settings", "PUT profile", "PUT connection", "DELETE connection", "PUT bindings", "POST control", "GET areas"} {
			method, path, _ := strings.Cut(route, " ")
			request(token, method, path, "{}", 403)
		}
	}
	admin := session("admin", "user")
	other := session("admin", "user")
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-token" {
			http.Error(w, "invalid", 401)
			return
		}
		var req map[string]string
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
		}
		switch r.URL.Path {
		case "/api/template":
			if req["template"] != areaTemplate {
				t.Error("expected fixed area template")
			}
			w.Write([]byte(`[{"id":"den","name":"Den","entities":[{"id":"light.lamp","name":"Lamp","state":"on"}]}]`))
		case "/api/services/light/turn_off":
			if req["entity_id"] != "light.lamp" {
				t.Error("wrong target")
			}
			w.Write([]byte("[]"))
		default:
			t.Errorf("unexpected endpoint %s", r.URL)
		}
	}))
	defer fake.Close()
	request(admin, "PUT", "connection", `{"url":"`+fake.URL+`","token":"private-token"}`, 200)
	request(admin, "PUT", "connection", `{"url":"`+fake.URL+`","token":"invalid"}`, 502)
	request(admin, "PUT", "profile", `{"version":1,"rooms":["Den"],"views":[{}]}`, 200)
	request(admin, "PUT", "bindings", `{"area:Den":"den"}`, 200)
	settings := request(admin, "GET", "settings", "", 200)
	if strings.Contains(settings, "private-token") || !strings.Contains(settings, "area:Den") {
		t.Fatal("unexpected settings")
	}
	if strings.Contains(request(other, "GET", "settings", "", 200), "Den") {
		t.Fatal("family data leak")
	}
	request(other, "GET", "areas", "", 409)
	if !strings.Contains(request(admin, "GET", "areas", "", 200), "light.lamp") {
		t.Fatal("missing device")
	}
	request(admin, "POST", "control", `{"id":"lock.door","on":false}`, 400)
	request(admin, "POST", "control", `{"id":"light.lamp","on":false}`, 200)
	request(admin, "DELETE", "connection", "", 200)
	request(admin, "GET", "areas", "", 409)
}
