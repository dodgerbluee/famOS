package api

import (
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/google/uuid"
)

func TestFlights(t *testing.T) {
	router, database := buildTestRouter(t)
	var sensor, state string
	var reads atomic.Int32
	home := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer private-token" {
			t.Error("token missing")
		}
		r.URL.Path = strings.Replace(r.URL.Path, "//", "/", 1)
		if r.URL.Path == "/api/template" {
			reads.Add(1)
			if body, _ := io.ReadAll(r.Body); !strings.Contains(string(body), "flightradar24") {
				t.Error("unexpected template")
			}
			fmt.Fprint(w, sensor)
			return
		}
		if r.URL.Path != "/api/states/sensor.flightradar24_current_in_area" {
			t.Errorf("unexpected path %s", r.URL.Path)
		}
		fmt.Fprint(w, state)
	}))
	defer home.Close()
	person := func(role, kind, family string) string {
		id := uuid.NewString()
		if _, err := database.Exec("INSERT INTO family_members(id,family_id,name,role,color,username) VALUES(?,?,'Test',?,'#888',?)", id, family, role, id); err != nil {
			t.Fatal(err)
		}
		token, err := auth.CreateSession(database, "test-secret", id, kind)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	newFamily := func(connected bool) string {
		id := uuid.NewString()
		if _, err := database.Exec("INSERT INTO families(id,name) VALUES(?,'Test')", id); err != nil {
			t.Fatal(err)
		}
		if connected {
			if _, err := database.Exec("INSERT INTO smart_home(family_id,base_url,token,kiosk_mode) VALUES(?,?,?,'view')", id, home.URL, database.Seal("private-token")); err != nil {
				t.Fatal(err)
			}
		}
		return id
	}
	get := func(token string, want int) (flightSky, string) {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/smart/flights", nil)
		r.AddCookie(&http.Cookie{Name: "session", Value: token})
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%d, expected %d: %s", w.Code, want, w.Body)
		}
		var sky flightSky
		if want == 200 {
			if err := json.Unmarshal(w.Body.Bytes(), &sky); err != nil {
				t.Fatal(err)
			}
		}
		return sky, w.Body.String()
	}

	get(person("admin", "user", newFamily(false)), 409)

	sensor = `{"id":""}`
	if sky, _ := get(person("admin", "user", newFamily(true)), 200); sky.Status != "missing" || sky.Flights == nil {
		t.Fatalf("without the integration: %+v", sky)
	}
	sensor = `{"id":"sensor.flightradar24_current_in_area","age":4.5,"lat":40.0,"lon":-100.0}`
	state = `{"state":"unavailable","attributes":{}}`
	if sky, _ := get(person("admin", "user", newFamily(true)), 200); sky.Status != "unavailable" {
		t.Fatalf("while the integration is down: %+v", sky)
	}
	state = `not json`
	get(person("admin", "user", newFamily(true)), 502)

	// A full flight to the north, one with hardly any details, and one without a place.
	state = `{"state":"3","attributes":{"latitude":40.0,"longitude":-100.0,"bounds":"40.4496,39.5504,-100.58,-99.41","flights":[
		{"id":"far","latitude":"40.2","longitude":-100.0,"altitude":34000,"heading":90,"ground_speed":450,"vertical_speed":0,"on_ground":0,"flight_number":"AB12","airline":"Alpha Airlines","airline_short":"Alpha",
		 "aircraft_category":"Airplane","aircraft_photo_medium":"https://example.com/a.jpg","aircraft_photo_large":"javascript:alert(1)",
		 "coordinates":[[10,20],[40.1,-100.0],[null,1]],"airport_origin_code_iata":"ORD","airport_origin_city":"Chicago","airport_origin_latitude":41.97,"airport_origin_longitude":-87.9,"airport_origin_timezone_offset":-21600,
		 "airport_destination_code_iata":"LAX","airport_destination_latitude":33.94,"airport_destination_longitude":-118.4,"time_scheduled_departure":1000,"time_real_departure":1060,"time_scheduled_arrival":9000},
		{"id":"near","latitude":40.0,"longitude":-99.9,"altitude":"N/A","callsign":null,"aircraft_category":"Helicopter"},
		{"id":"lost","latitude":null,"longitude":null}]}}`
	reads.Store(0)
	family := newFamily(true)
	admin, kiosk := person("admin", "user", family), person("kiosk", "kiosk", family)
	sky, _ := get(admin, 200)
	if sky.Status != "ok" || sky.RangeKm != 49.99 || sky.Age < 4.5 || len(sky.Flights) != 2 {
		t.Fatalf("%+v", sky)
	}
	near, far := sky.Flights[0], sky.Flights[1]
	if near.ID != "near" || !near.Helicopter || near.AltitudeFt != nil || near.From != nil || near.Progress != nil || math.Abs(near.X-8.52) > 0.02 || math.Abs(near.Y) > 0.02 {
		t.Errorf("near: %+v", near)
	}
	if far.X != 0 || math.Abs(far.Y-22.24) > 0.02 || far.Airline != "Alpha" || far.Photo != "https://example.com/a.jpg" || far.Departed != 1060 || far.Arrives != 9000 {
		t.Errorf("far: %+v", far)
	}
	if len(far.Trail) != 1 || math.Abs(far.Trail[0][1]-11.12) > 0.02 {
		t.Errorf("trail: %v", far.Trail)
	}
	if far.From.X != nil || far.To == nil || far.Progress == nil || *far.Progress < 0.3 || *far.Progress > 0.5 || math.Abs(far.RouteKm-2800) > 50 {
		t.Errorf("route: %+v %+v", far, far.From)
	}

	// Wall screens share the reading, and are not told where home is.
	if _, body := get(kiosk, 200); strings.Contains(body, "latitude") || strings.Contains(body, "-100") || reads.Load() != 1 {
		t.Errorf("wall screen after %d readings: %s", reads.Load(), body)
	}

	// Once they have left they are still listed, with how close they came.
	start := time.Unix(1_700_000_000, 0)
	remember := func(at time.Time) {
		t.Helper()
		if err := recordFlights(t.Context(), database, at); err != nil {
			t.Fatal(err)
		}
	}
	remember(start)
	if sky, _ := get(admin, 200); len(sky.Recent) != 0 {
		t.Errorf("overhead and recent at once: %+v", sky.Recent)
	}
	state = strings.Replace(state, `"longitude":-99.9`, `"longitude":-99.5`, 1)
	remember(start.Add(time.Minute))
	sensor = strings.Replace(sensor, "4.5", "900", 1)
	remember(start.Add(time.Hour))
	sensor = strings.Replace(sensor, "900", "4.5", 1)
	state = `{"state":"0","attributes":{"latitude":40.0,"longitude":-100.0,"flights":[]}}`
	remember(start.Add(2 * time.Hour))
	// A change to the connection drops the shared reading.
	if _, err := database.Exec("UPDATE smart_home SET base_url=base_url||'/' WHERE family_id=?", family); err != nil {
		t.Fatal(err)
	}
	sky, _ = get(kiosk, 200)
	if len(sky.Flights) != 0 || len(sky.Recent) != 2 || sky.Recent[0].ID != "near" || sky.Recent[0].SeenAt != start.Add(time.Minute).Unix() || math.Abs(sky.Recent[0].ClosestKm-8.52) > 0.02 || sky.Recent[1].To.Code != "LAX" {
		t.Errorf("recent: %+v", sky.Recent)
	}
	many := []flight{}
	for i := range flightsKept + 10 {
		many = append(many, flight{ID: fmt.Sprint("many", i), OnGround: i == 0})
	}
	if err := rememberFlights(t.Context(), database, family, many, start.Add(3*time.Hour)); err != nil {
		t.Fatal(err)
	}
	var kept int
	if err := database.QueryRow("SELECT COUNT(*) FROM recent_flights WHERE family_id=?", family).Scan(&kept); err != nil || kept != flightsKept {
		t.Errorf("kept %d: %v", kept, err)
	}
	if sky, _ := get(admin, 200); len(sky.Recent) != flightsShown {
		t.Errorf("shown: %d", len(sky.Recent))
	}

	get(person("kid", "user", family), 403)
	if _, err := database.Exec("UPDATE smart_home SET kiosk_mode='admin' WHERE family_id=?", family); err != nil {
		t.Fatal(err)
	}
	get(kiosk, 403)
}
