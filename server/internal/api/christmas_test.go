package api

import (
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/google/uuid"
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
	request("", "GET", "art", "", 401)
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

}
