package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/go-chi/chi/v5"
)

func TestACameraWithACodeStaysClosedUntilItIsEntered(t *testing.T) {
	database, call := household(t)
	code := func(who, camera, value string) int {
		return call(who, "PUT", "/api/cameras/"+camera+"/code", `{"code":"`+value+`"}`).Code
	}
	open := func(who, value string) int {
		return call(who, "POST", "/api/cameras/front/open", `{"code":"`+value+`"}`).Code
	}
	// Without a code the request gets past the lock, to a Frigate that is not there.
	view := func(who, camera string) bool {
		return call(who, "GET", "/api/cameras/"+camera+"/snapshot", "").Code != 403
	}
	if code("sam", "front", "2468") != 403 || code("mom", "front", "12") != 400 || code("mom", "front", "abcd") != 400 {
		t.Fatal("a code was set by a kid, or a bad one was taken")
	}
	expect(t, call("mom", "PUT", "/api/cameras/front/code", `{}`), 400, "no code given")
	if code("mom", "front", "2468") != 200 {
		t.Fatal("an admin could not set a code")
	}
	if got := strings.TrimSpace(call("dad", "GET", "/api/cameras/codes", "").Body.String()); got != `["front"]` {
		t.Error("list:", got)
	}
	if settings := call("mom", "GET", "/api/settings", "").Body.String(); strings.Contains(settings, "argon") || !strings.Contains(settings, `"camera_codes_secret":"********"`) {
		t.Error("the settings show the codes:", settings)
	}
	expect(t, call("mom", "PUT", "/api/settings", `{"camera_codes_secret":""}`), 400, "erase through the settings")

	if view("mom", "front") || call("mom", "GET", "/api/cameras/front/stream", "").Code != 403 || !view("mom", "yard") {
		t.Error("the code is for one camera, and for everyone")
	}
	if open("dad", "1111") != 403 || view("dad", "front") {
		t.Error("a wrong code opened it")
	}
	if open("dad", "2468") != 200 || !view("dad", "front") || view("mom", "front") {
		t.Error("the code opens it for the one who entered it")
	}
	expect(t, call("dad", "POST", "/api/cameras/front/close", ""), 200, "close")
	if view("dad", "front") {
		t.Error("still open after closing")
	}
	open("dad", "2468")
	code("mom", "front", "1357")
	if view("dad", "front") || open("dad", "2468") != 403 {
		t.Error("the code from before still works")
	}
	for range 8 {
		open("mom", "0000")
	}
	if open("mom", "1357") != 429 || open("dad", "1357") != 200 {
		t.Error("guessing should stop the one who guesses, and nobody else")
	}
	code("mom", "front", "")
	if !view("mom", "front") {
		t.Error("closed without a code")
	}
	if _, err := database.Exec(`UPDATE app_settings SET value = 'broken' WHERE key = ?`, cameraCodesKey); err != nil {
		t.Fatal(err)
	}
	if view("mom", "front") {
		t.Error("codes that cannot be read must not open the cameras")
	}
}

func TestACameraClosesWhenNobodyWatches(t *testing.T) {
	_, database := buildTestRouter(t)
	codes := newCameraCodes(database, NewHub())
	now := time.Now()
	codes.now = func() time.Time { return now }
	hash, err := auth.HashPassword("2468")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO app_settings (key, value) VALUES (?, ?)`, cameraCodesKey, `{"Front-Door":"`+hash+`"}`); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", "/", strings.NewReader(`{"code":"2468"}`))
	route := chi.NewRouteContext()
	route.URLParams.Add("name", "Front-Door")
	ctx := auth.WithUser(r.Context(), &auth.UserInfo{MemberID: "m", SessionID: "s"})
	r = r.WithContext(context.WithValue(ctx, chi.RouteCtxKey, route))
	if codes.mayWatchEntity(r, "camera.front_door") || !codes.mayWatchEntity(r, "camera.yard") {
		t.Error("Home Assistant shows the same camera without its code")
	}
	codes.Open(httptest.NewRecorder(), r)
	for range 3 {
		now = now.Add(cameraOpenFor - time.Second)
		if !codes.watching(r) {
			t.Fatal("closed while it was watched")
		}
	}
	if !codes.mayWatchEntity(r, "camera.front_door") {
		t.Error("the code did not open it in Home Assistant")
	}
	now = now.Add(cameraOpenFor + time.Second)
	if codes.watching(r) {
		t.Error("still open after nobody watched")
	}
	rec := httptest.NewRecorder()
	codes.guard(http.NotFoundHandler()).ServeHTTP(rec, r)
	expect(t, rec, 403, "guard")
}
