package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/google/uuid"
)

func TestSmartAccessAndConnection(t *testing.T) {
	router, database := buildTestRouter(t)
	var lastFamily string
	session := func(role, kind string) string {
		family, id := uuid.NewString(), uuid.NewString()
		lastFamily = family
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
		for _, route := range []string{"GET settings", "PUT profile", "PUT connection", "POST connection/test", "DELETE connection", "PUT bindings", "POST control", "GET areas"} {
			method, path, _ := strings.Cut(route, " ")
			request(token, method, path, "{}", 403)
		}
	}
	admin := session("admin", "user")
	adminFamily := lastFamily
	id := uuid.NewString()
	if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?,'Screen','kiosk','#888',?)", id, lastFamily, id); err != nil {
		t.Fatal(err)
	}
	kiosk, err := auth.CreateSession(database, "test-secret", id, "kiosk")
	if err != nil {
		t.Fatal(err)
	}
	other := session("admin", "user")
	fake := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-token" {
			http.Error(w, "invalid", 401)
			return
		}
		if r.URL.Path == "/api/camera_proxy/camera.den" {
			w.Write([]byte{0xff, 0xd8, 0xff, 0xdb})
			return
		}
		if r.URL.Path == "/api/camera_proxy_stream/camera.den" {
			w.Header().Set("Content-Type", "multipart/x-mixed-replace; boundary=test")
			w.Write([]byte("--test\r\nContent-Type: image/jpeg\r\n\r\n\xff\xd8\xff\xdb\r\n--test--\r\n"))
			return
		}
		if strings.HasSuffix(r.URL.Path, "/volume_set") || strings.HasSuffix(r.URL.Path, "/set_value") {
			var req struct {
				ID     string  `json:"entity_id"`
				Value  float64 `json:"value"`
				Volume float64 `json:"volume_level"`
			}
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if !(req.ID == "media_player.sound" && req.Volume == 0.37 || req.ID == "number.noise_volume" && req.Value == 37) {
				t.Errorf("unexpected volume: %+v", req)
			}
			w.Write([]byte("[]"))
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
			w.Write([]byte(`[{"id":"den","name":"Den","entities":[{"id":"light.lamp","name":"Lamp","state":"on"},{"id":"camera.den","name":"Den camera","state":"idle"},{"id":"media_player.sound","name":"Noise","state":"idle","volume":0.25},{"id":"switch.noise","state":"on","device":"machine"},{"id":"number.noise_volume","state":"35","device":"machine"}]},{"id":"","name":"Unassigned","entities":[{"id":"switch.plug","state":"off"}]}]`))
		case "/api/services/media_player/media_play":
			if req["entity_id"] != "media_player.sound" {
				t.Error("wrong player")
			}
			w.Write([]byte("[]"))
		case "/api/services/switch/turn_on":
			if req["entity_id"] != "switch.plug" {
				t.Error("wrong switch")
			}
			w.Write([]byte("[]"))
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
	if body := request(admin, "POST", "connection/test", `{"url":"`+fake.URL+`","token":"private-token"}`, 200); !strings.Contains(body, `"ok":true`) || strings.Contains(request(admin, "GET", "settings", "", 200), fake.URL) {
		t.Fatalf("test before saving: %s", body)
	}
	request(admin, "PUT", "connection", `{"url":"`+fake.URL+`","token":"private-token"}`, 200)
	request(admin, "PUT", "connection", `{"url":"`+fake.URL+`","token":""}`, 200)
	request(admin, "PUT", "connection", `{"url":"http://elsewhere.example.com","token":""}`, 400)
	request(admin, "POST", "connection/test", `{"url":"http://elsewhere.example.com","token":""}`, 400)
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
	request(kiosk, "GET", "settings", "", 403)
	request(kiosk, "PUT", "access", `{"mode":"control"}`, 403)
	dashboard := request(kiosk, "GET", "dashboard", "", 200)
	if strings.Contains(dashboard, fake.URL) || strings.Contains(dashboard, "private-token") || !strings.Contains(dashboard, `"mode":"control"`) {
		t.Fatal("incorrect kiosk dashboard")
	}
	const off = `{"id":"light.lamp","on":false}`
	request(kiosk, "POST", "control", off, 200)
	const plug = `{"id":"switch.plug","on":true}`
	request(kiosk, "POST", "control", plug, 403)
	request(admin, "PUT", "bindings", `{"christmas:front":"switch.plug"}`, 200)
	request(kiosk, "POST", "control", plug, 200)
	for _, key := range []string{"admin:switch.plug", "hide:switch.plug"} {
		request(admin, "PUT", "bindings", `{"christmas:front":"switch.plug","`+key+`":"1"}`, 200)
		request(kiosk, "POST", "control", plug, 403)
	}
	request(admin, "PUT", "bindings", `{"christmas:front":"switch.plug","christmas:enabled":"0"}`, 200)
	request(kiosk, "POST", "control", plug, 403)
	request(kiosk, "POST", "control", `{"id":"light.other","on":false}`, 403)
	request(admin, "PUT", "bindings", `{"hide:light.lamp":"1"}`, 200)
	if strings.Contains(request(kiosk, "GET", "areas", "", 200), "light.lamp") {
		t.Fatal("hidden device visible")
	}
	request(kiosk, "POST", "control", off, 403)
	request(admin, "PUT", "bindings", `{"admin:light.lamp":"1"}`, 200)
	request(kiosk, "POST", "control", off, 403)
	request(admin, "POST", "control", off, 200)
	request(admin, "PUT", "bindings", "{}", 200)
	const camera = "camera?marker=marker%3Aden"
	request(kiosk, "PUT", "marker", "{}", 403)
	request(admin, "PUT", "marker", `{"key":"admin:light.lamp","value":null}`, 400)
	request(admin, "PUT", "marker", `{"key":"marker:den","value":"{}"}`, 400)
	request(admin, "PUT", "bindings", `{"admin:light.lamp":"1"}`, 200)
	wrong, _ := json.Marshal(map[string]string{"key": "marker:den", "value": `{"scene":"room:Kitchen","kind":"camera","camera":"camera.den"}`})
	request(admin, "PUT", "marker", string(wrong), 400)
	marker, _ := json.Marshal(map[string]string{"key": "marker:den", "value": `{"kind":"camera","scene":"room:Den","camera":"camera.den"}`})
	if !strings.Contains(request(admin, "PUT", "marker", string(marker), 200), "admin:light.lamp") {
		t.Fatal("marker replaced device permissions")
	}
	request(admin, "GET", camera, "", 200)
	request(admin, "PUT", "marker", `{"key":"marker:den","value":null}`, 200)
	const play = `{"id":"media_player.sound","on":true}`
	request(admin, "GET", camera, "", 403)
	request(admin, "POST", "control", play, 403)
	setMarker := func(shared bool, restrictions map[string]string) {
		t.Helper()
		data, _ := json.Marshal(smartMarker{Kind: "nanit", Camera: "camera.den", Shared: shared})
		audio, _ := json.Marshal(smartMarker{Kind: "sound", Sound: "media_player.sound", Shared: shared})
		restrictions["marker:den"] = string(data)
		restrictions["marker:sound"] = string(audio)
		payload, _ := json.Marshal(restrictions)
		request(admin, "PUT", "bindings", string(payload), 200)
	}
	const volume = `{"key":"marker:sound","id":"media_player.sound","percent":37}`
	const noise = `{"key":"marker:sound","id":"number.noise_volume","percent":37}`
	machine, _ := json.Marshal(map[string]string{"key": "marker:sound", "value": `{"kind":"sound","sound":"switch.noise"}`})
	request(admin, "PUT", "marker", string(machine), 200)
	request(admin, "POST", "volume", noise, 200)
	request(admin, "POST", "volume", volume, 403)
	setMarker(false, map[string]string{})
	request(admin, "POST", "volume", volume, 200)
	request(admin, "POST", "volume", strings.Replace(volume, "37", "101", 1), 400)
	request(kiosk, "POST", "volume", volume, 403)
	request(kiosk, "GET", camera, "", 403)
	request(other, "GET", camera, "", 403)
	if strings.Contains(request(kiosk, "GET", "dashboard", "", 200), "marker:den") {
		t.Fatal("private marker on kiosk")
	}
	if strings.Contains(request(kiosk, "GET", "areas", "", 200), "camera.den") {
		t.Fatal("camera discovery leaked")
	}
	request(kiosk, "POST", "control", play, 403)
	request(admin, "POST", "control", play, 200)
	if !strings.HasPrefix(request(admin, "GET", camera, "", 200), "\xff\xd8") {
		t.Fatal("expected jpeg")
	}
	if !strings.Contains(request(admin, "GET", camera+"&stream=1", "", 200), "image/jpeg") {
		t.Fatal("expected stream")
	}
	setMarker(true, map[string]string{"admin:camera.den": "1"})
	request(kiosk, "GET", camera, "", 403)
	setMarker(true, map[string]string{"hide:camera.den": "1"})
	request(admin, "GET", camera, "", 403)
	setMarker(true, map[string]string{})
	request(kiosk, "POST", "volume", volume, 200)
	request(kiosk, "POST", "control", play, 200)
	request(kiosk, "GET", camera, "", 200)
	// A person with permission is a guest too, but the choice for wall screens
	// does not apply to them.
	parentID := uuid.NewString()
	if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?,'Dad','parent','#888',?)", parentID, adminFamily, parentID); err != nil {
		t.Fatal(err)
	}
	parent, err := auth.CreateSession(database, "test-secret", parentID, "user")
	if err != nil {
		t.Fatal(err)
	}
	may := func(permission string) {
		t.Helper()
		if _, err := database.Exec("INSERT INTO permission_overrides(id,member_id,permission,allowed) VALUES(?,?,?,TRUE)", uuid.NewString(), parentID, permission); err != nil {
			t.Fatal(err)
		}
	}
	request(parent, "GET", "dashboard", "", 403)
	may("smart.view")
	if !strings.Contains(request(parent, "GET", "dashboard", "", 200), `"mode":"view"`) {
		t.Fatal("a person who may only look was offered the switches")
	}
	request(parent, "GET", "settings", "", 403)
	request(parent, "POST", "control", off, 403)
	may("smart.control")
	request(parent, "POST", "control", off, 200)
	request(parent, "PUT", "bindings", "{}", 403)

	request(admin, "PUT", "access", `{"mode":"view"}`, 200)
	request(parent, "POST", "control", off, 200)
	request(kiosk, "POST", "volume", volume, 403)
	request(kiosk, "GET", camera, "", 200)
	request(kiosk, "POST", "control", play, 403)
	request(kiosk, "GET", "dashboard", "", 200)
	request(kiosk, "POST", "control", off, 403)
	request(admin, "PUT", "access", `{"mode":"admin"}`, 200)
	request(kiosk, "GET", "access", "", 200)
	request(kiosk, "GET", "dashboard", "", 403)
	request(kiosk, "GET", camera, "", 403)
	request(kiosk, "GET", "areas", "", 403)
	request(kiosk, "POST", "control", off, 403)
	request(admin, "DELETE", "connection", "", 200)
	request(admin, "GET", "areas", "", 409)
}

func TestHousePhotoComesFromTheSmartHomeFile(t *testing.T) {
	router, database := buildTestRouter(t)
	family := uuid.NewString()
	if _, err := database.Exec("INSERT INTO families(id,name) VALUES(?, 'Test')", family); err != nil {
		t.Fatal(err)
	}
	session := func(role, kind string) string {
		id := uuid.NewString()
		if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?, 'Test',?,'#888',?)", id, family, role, id); err != nil {
			t.Fatal(err)
		}
		token, err := auth.CreateSession(database, "test-secret", id, kind)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	get := func(token, path string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("GET", path, nil)
		r.AddCookie(&http.Cookie{Name: "session", Value: token})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	admin, wall := session("admin", "user"), session("kiosk", "kiosk")
	address := func() string {
		t.Helper()
		w := get(admin, "/api/smart/house-photo")
		var found struct{ URL string }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &found) != nil {
			t.Fatalf("house photo: %d %s", w.Code, w.Body)
		}
		return found.URL
	}
	if got := address(); got != "" {
		t.Fatalf("no Smart home file yet, but got %q", got)
	}
	store := func(profile string) {
		t.Helper()
		if _, err := database.Exec("INSERT INTO smart_home(family_id,profile,kiosk_mode) VALUES(?,?,'view') ON CONFLICT(family_id) DO UPDATE SET profile=excluded.profile", family, profile); err != nil {
			t.Fatal(err)
		}
	}
	store(`{"photos":[{"room":1,"image":"data:image/jpeg;base64,/9j/2w=="}]}`)
	if got := address(); got != "" {
		t.Fatalf("a room is not the house, but got %q", got)
	}
	store(`{"photos":[{"image":"data:image/jpeg;base64,PHNjcmlwdD4="}]}`)
	if got := address(); got != "" {
		t.Fatalf("not a picture, but got %q", got)
	}
	store(`{"photos":[{"room":1,"image":"data:image/png;base64,AAAA"},{"image":"data:image/jpeg;base64,/9j/2w=="}]}`)
	url := address()
	for _, path := range []string{"/api/smart/settings", "/api/smart/dashboard"} {
		if w := get(admin, path); w.Code != 200 || strings.Contains(w.Body.String(), "/9j/") || !strings.Contains(w.Body.String(), url) {
			t.Fatalf("%s should have the address of the photo and not the photo: %d %s", path, w.Code, w.Body)
		}
	}
	for who, token := range map[string]string{"admin": admin, "wall": wall} {
		w := get(token, url)
		if w.Code != 200 || w.Header().Get("Content-Type") != "image/jpeg" || w.Body.String() != "\xff\xd8\xff\xdb" {
			t.Fatalf("%s: %d %s %q", who, w.Code, w.Header().Get("Content-Type"), w.Body)
		}
	}
	if _, err := database.Exec("UPDATE smart_home SET kiosk_mode='admin' WHERE family_id=?", family); err != nil {
		t.Fatal(err)
	}
	if w := get(wall, url); w.Code != 403 {
		t.Fatalf("a wall screen without Smart got %d", w.Code)
	}
}
