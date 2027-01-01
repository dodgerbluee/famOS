package service

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

func setupWeatherDB(t *testing.T) *db.DB {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	return database
}

func fakeOpenMeteo(t *testing.T, forecastCalls *atomic.Int64, delay time.Duration) *httptest.Server {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("/v1/forecast", func(w http.ResponseWriter, r *http.Request) {
		if forecastCalls != nil {
			forecastCalls.Add(1)
		}
		if delay > 0 {
			time.Sleep(delay)
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{
			"current_weather": map[string]any{"temperature": 72.5, "windspeed": 5.0, "winddirection": 180, "weathercode": 0},
			"hourly": map[string]any{
				"time":           []string{"2099-01-01T00:00", "2099-01-01T01:00"},
				"temperature_2m": []float64{70, 69},
				"weathercode":    []int{0, 1},
			},
			"daily": map[string]any{
				"time":               []string{"2099-01-01"},
				"temperature_2m_max": []float64{80},
				"temperature_2m_min": []float64{60},
				"sunrise":            []string{"2099-01-01T07:10"},
				"sunset":             []string{"2099-01-01T18:20"},
			},
		})
	})
	mux.HandleFunc("/v1/air-quality", func(w http.ResponseWriter, r *http.Request) {
		json.NewEncoder(w).Encode(map[string]any{"current": map[string]any{"us_aqi": 30}})
	})
	return httptest.NewServer(mux)
}

func newTestWeatherService(t *testing.T, database *db.DB, baseURL string) *WeatherService {
	t.Helper()
	svc := NewWeatherService(database, 33.0, -96.0, "UTC")
	svc.baseURL = baseURL
	svc.airBaseURL = baseURL
	svc.placesBaseURL = baseURL
	return svc
}

// Page loads must never each trigger an upstream call: repeated GetWeather
// within the fresh window is served from the shared cache.
func TestGetWeatherServesCacheWithinTTL(t *testing.T) {
	database := setupWeatherDB(t)
	var calls atomic.Int64
	srv := fakeOpenMeteo(t, &calls, 0)
	defer srv.Close()

	svc := newTestWeatherService(t, database, srv.URL)
	ctx := context.Background()

	first, err := svc.GetWeather(ctx)
	if err != nil {
		t.Fatalf("first GetWeather: %v", err)
	}
	if first.Temperature != 72.5 {
		t.Errorf("temperature = %v, want 72.5", first.Temperature)
	}
	for i := 0; i < 10; i++ {
		if _, err := svc.GetWeather(ctx); err != nil {
			t.Fatalf("cached GetWeather: %v", err)
		}
	}
	if got := calls.Load(); got != 1 {
		t.Errorf("upstream forecast calls = %d, want 1", got)
	}
}

// Concurrent cold-start callers must collapse into a single upstream fetch.
func TestGetWeatherSingleFlight(t *testing.T) {
	database := setupWeatherDB(t)
	var calls atomic.Int64
	srv := fakeOpenMeteo(t, &calls, 50*time.Millisecond)
	defer srv.Close()

	svc := newTestWeatherService(t, database, srv.URL)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := svc.GetWeather(context.Background()); err != nil {
				t.Errorf("GetWeather: %v", err)
			}
		}()
	}
	wg.Wait()

	if got := calls.Load(); got != 1 {
		t.Errorf("upstream forecast calls = %d, want 1 (single-flight)", got)
	}
}

// When upstream fails, the last good snapshot is served instead of an error,
// so client retries cannot hammer the rate-limited API.
func TestGetWeatherServesStaleOnUpstreamFailure(t *testing.T) {
	database := setupWeatherDB(t)
	var calls atomic.Int64
	srv := fakeOpenMeteo(t, &calls, 0)

	svc := newTestWeatherService(t, database, srv.URL)
	if _, err := svc.GetWeather(context.Background()); err != nil {
		t.Fatalf("initial fetch: %v", err)
	}
	srv.Close()

	// Force the cache stale, then break upstream.
	if err := svc.Refresh(context.Background()); err == nil {
		t.Fatal("expected refresh against closed server to fail")
	}
	data, err := svc.GetWeather(context.Background())
	if err != nil {
		t.Fatalf("GetWeather after upstream failure: %v", err)
	}
	if data.Temperature != 72.5 {
		t.Errorf("stale temperature = %v, want 72.5", data.Temperature)
	}
}

// Refresh (the scheduler path) bypasses the fresh window.
func TestRefreshForcesUpstreamFetch(t *testing.T) {
	database := setupWeatherDB(t)
	var calls atomic.Int64
	srv := fakeOpenMeteo(t, &calls, 0)
	defer srv.Close()

	svc := newTestWeatherService(t, database, srv.URL)
	if _, err := svc.GetWeather(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := svc.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := calls.Load(); got != 2 {
		t.Errorf("upstream forecast calls = %d, want 2", got)
	}
}

func TestWeatherFollowsTheChosenUnits(t *testing.T) {
	for _, test := range []struct {
		units, asked    string
		raw, visibility float64
	}{
		{"imperial", "fahrenheit mph inch", 52800, 10},
		{"metric", "celsius kmh mm", 10000, 10},
	} {
		database := setupWeatherDB(t)
		if _, err := database.Exec(`INSERT INTO app_settings (key, value) VALUES ('display_units', ?)`, `"`+test.units+`"`); err != nil {
			t.Fatal(err)
		}
		var asked string
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/v1/forecast" {
				q := r.URL.Query()
				asked = q.Get("temperature_unit") + " " + q.Get("windspeed_unit") + " " + q.Get("precipitation_unit")
			}
			json.NewEncoder(w).Encode(map[string]any{
				"current_weather": map[string]any{"temperature": 21},
				"hourly":          map[string]any{"time": []string{time.Now().UTC().Format("2006-01-02T15") + ":00"}, "temperature_2m": []float64{21}, "visibility": []float64{test.raw}},
			})
		}))
		defer server.Close()
		weather, err := newTestWeatherService(t, database, server.URL).fetch(context.Background())
		if err != nil {
			t.Fatal(err)
		}
		if asked != test.asked || weather.Units != test.units || weather.Visibility != test.visibility {
			t.Errorf("%s: asked for %q, got units %q and visibility %v", test.units, asked, weather.Units, weather.Visibility)
		}
	}
}

func TestFindPlaces(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/search" || r.URL.Query().Get("name") != "New York & more" {
			http.Error(w, "no", http.StatusBadRequest)
			return
		}
		fmt.Fprint(w, `{"results":[{"name":"New York","admin1":"New York","country":"United States","latitude":40.71,"longitude":-74.01},{"name":"Monaco","country":"Monaco","latitude":43.7,"longitude":7.4}]}`)
	}))
	defer server.Close()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	places, err := newTestWeatherService(t, database, server.URL).FindPlaces(context.Background(), "New York & more")
	if err != nil || len(places) != 2 || places[0] != (Place{Name: "New York, United States", Lat: 40.71, Lon: -74.01}) || places[1].Name != "Monaco" {
		t.Fatalf("%+v, %v", places, err)
	}
	if _, err := newTestWeatherService(t, database, server.URL).FindPlaces(context.Background(), "x"); err == nil {
		t.Fatal("a refused search looks like no results")
	}
}

func TestOldWeatherLosesWhatIsOver(t *testing.T) {
	database := setupWeatherDB(t)
	svc := NewWeatherService(database, 33.0, -96.0, "America/Chicago")
	fetched := time.Date(2026, 12, 29, 20, 5, 0, 0, svc.tzLocation)
	snapshot := &WeatherData{
		Temperature: 72, High: 80, Low: 60, Sunrise: "2026-12-29T07:28", Sunset: "2026-12-29T17:30", Dusk: "2026-12-29T18:00",
		Daily: []DailyForecast{{Date: "2026-12-29", High: 80, Low: 60}, {Date: "2026-12-30", High: 50, Low: 30, Sunrise: "2026-12-30T07:29"}},
		Hourly: []HourlyWeather{{Time: "2026-12-29T20:00", Temperature: 72}, {Time: "2026-12-30T06:00", Temperature: 34, Condition: "Snow"},
			{Time: "2026-12-30T07:00", Temperature: 33}},
	}
	got := svc.asOf(snapshot, fetched, time.Date(2026, 12, 30, 6, 30, 0, 0, svc.tzLocation))
	if got.Temperature != 34 || got.Condition != "Snow" || got.High != 50 || got.Low != 30 || len(got.Daily) != 1 || len(got.Hourly) != 2 {
		t.Errorf("next morning = %+v", got)
	}
	if got.Hourly[0].Time != "2026-12-30T06:00:00-06:00" || got.Sunrise != "2026-12-30T07:29:00-06:00" {
		t.Errorf("times without the household's offset: %s, %s", got.Hourly[0].Time, got.Sunrise)
	}
	if snapshot.Temperature != 72 || len(snapshot.Hourly) != 3 {
		t.Error("the kept snapshot changed")
	}
}

func TestWeatherFromDaysAgoIsNotShown(t *testing.T) {
	database := setupWeatherDB(t)
	var calls atomic.Int64
	srv := fakeOpenMeteo(t, &calls, 0)
	svc := newTestWeatherService(t, database, srv.URL)
	if _, err := svc.GetWeather(context.Background()); err != nil {
		t.Fatal(err)
	}
	srv.Close()
	for _, test := range []struct {
		age   time.Duration
		shown bool
	}{{3 * time.Hour, true}, {60 * time.Hour, false}} {
		if _, err := database.Exec(`UPDATE ai_cache SET content = json_set(content, '$.fetchedAt', ?)`, time.Now().Add(-test.age).Format(time.RFC3339)); err != nil {
			t.Fatal(err)
		}
		if _, err := svc.GetWeather(context.Background()); (err == nil) != test.shown {
			t.Errorf("%v old: %v", test.age, err)
		}
	}
}
