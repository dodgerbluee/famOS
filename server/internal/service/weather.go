package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

const (
	weatherCacheKey = "weather:current"
	weatherFreshTTL = 30 * time.Minute
	// After this, no forecast is more honest than an old one.
	weatherUsableFor = 12 * time.Hour
)

type WeatherService struct {
	db            *db.DB
	client        *http.Client
	defaultLat    float64
	defaultLon    float64
	tzLocation    *time.Location
	baseURL       string
	placesBaseURL string
	airBaseURL    string

	fetchMu  sync.Mutex // single-flight: only one upstream fetch at a time
	failedAt time.Time
	failure  error
}

func NewWeatherService(database *db.DB, lat, lon float64, timezone string) *WeatherService {
	loc, err := time.LoadLocation(timezone)
	if err != nil {
		loc = time.UTC
	}
	return &WeatherService{
		db:            database,
		client:        &http.Client{Timeout: 15 * time.Second},
		defaultLat:    lat,
		defaultLon:    lon,
		tzLocation:    loc,
		baseURL:       "https://api.open-meteo.com",
		placesBaseURL: "https://geocoding-api.open-meteo.com",
		airBaseURL:    "https://air-quality-api.open-meteo.com",
	}
}

// ErrNoLocation means nobody has said where the house is.
var ErrNoLocation = errors.New("weather is not set up yet: add your location in Settings")

func (s *WeatherService) HasLocation() bool {
	lat, lon := s.userLocation()
	return lat != 0 || lon != 0
}

func (s *WeatherService) userLocation() (float64, float64) {
	var raw string
	if err := s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'location_lat'`).Scan(&raw); err == nil {
		var v string
		if json.Unmarshal([]byte(raw), &v) == nil {
			if f, err := strconv.ParseFloat(v, 64); err == nil && f != 0 {
				lat := f
				if err := s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'location_lon'`).Scan(&raw); err == nil {
					if json.Unmarshal([]byte(raw), &v) == nil {
						if f, err := strconv.ParseFloat(v, 64); err == nil {
							return lat, f
						}
					}
				}
			}
		}
	}
	return s.defaultLat, s.defaultLon
}

type AirQuality struct {
	AQI   int     `json:"aqi"`
	Level string  `json:"level"`
	PM25  float64 `json:"pm25"`
	PM10  float64 `json:"pm10"`
	Dust  float64 `json:"dust"`
}

type WeatherData struct {
	Units         string          `json:"units"`
	Temperature   float64         `json:"temperature"`
	FeelsLike     float64         `json:"feelsLike"`
	Condition     string          `json:"condition"`
	High          float64         `json:"high"`
	Low           float64         `json:"low"`
	Humidity      int             `json:"humidity"`
	WindSpeed     float64         `json:"windSpeed"`
	WindDirection int             `json:"windDirection"`
	UVIndex       float64         `json:"uvIndex"`
	DewPoint      float64         `json:"dewPoint"`
	Visibility    float64         `json:"visibility"`
	Pressure      float64         `json:"pressure"`
	Sunrise       string          `json:"sunrise"`
	Sunset        string          `json:"sunset"`
	Dusk          string          `json:"dusk"`
	PrecipProb    int             `json:"precipProb"`
	Hourly        []HourlyWeather `json:"hourly"`
	Daily         []DailyForecast `json:"daily"`
	AirQuality    *AirQuality     `json:"airQuality,omitempty"`
	FetchedAt     string          `json:"fetchedAt"`
}

type HourlyWeather struct {
	Time          string  `json:"time"`
	Temperature   float64 `json:"temperature"`
	FeelsLike     float64 `json:"feelsLike"`
	Precipitation float64 `json:"precipitation"`
	PrecipProb    int     `json:"precipProb"`
	Humidity      int     `json:"humidity"`
	WindSpeed     float64 `json:"windSpeed"`
	WeatherCode   int     `json:"weatherCode"`
	Condition     string  `json:"condition"`
}

type DailyForecast struct {
	Date       string  `json:"date"`
	High       float64 `json:"high"`
	Low        float64 `json:"low"`
	Condition  string  `json:"condition"`
	PrecipProb int     `json:"precipProb"`
	PrecipSum  float64 `json:"precipSum"`
	UVIndex    float64 `json:"uvIndex"`
	Sunrise    string  `json:"sunrise"`
	Sunset     string  `json:"sunset"`
	Dusk       string  `json:"dusk"`
}

type openMeteoResponse struct {
	CurrentWeather struct {
		Temperature   float64 `json:"temperature"`
		WindSpeed     float64 `json:"windspeed"`
		WindDirection int     `json:"winddirection"`
		WeatherCode   int     `json:"weathercode"`
	} `json:"current_weather"`
	Hourly struct {
		Time          []string  `json:"time"`
		Temperature   []float64 `json:"temperature_2m"`
		ApparentTemp  []float64 `json:"apparent_temperature"`
		Precipitation []float64 `json:"precipitation"`
		PrecipProb    []int     `json:"precipitation_probability"`
		WeatherCode   []int     `json:"weathercode"`
		Humidity      []int     `json:"relativehumidity_2m"`
		WindSpeed     []float64 `json:"windspeed_10m"`
		DewPoint      []float64 `json:"dewpoint_2m"`
		Visibility    []float64 `json:"visibility"`
		Pressure      []float64 `json:"surface_pressure"`
	} `json:"hourly"`
	Daily struct {
		Time           []string  `json:"time"`
		TemperatureMax []float64 `json:"temperature_2m_max"`
		TemperatureMin []float64 `json:"temperature_2m_min"`
		UVIndexMax     []float64 `json:"uv_index_max"`
		PrecipProb     []int     `json:"precipitation_probability_max"`
		PrecipSum      []float64 `json:"precipitation_sum"`
		WeatherCode    []int     `json:"weathercode"`
		Sunrise        []string  `json:"sunrise"`
		Sunset         []string  `json:"sunset"`
	} `json:"daily"`
}

// GetWeather returns the shared cached snapshot, refreshing upstream at most
// once per weatherFreshTTL across all callers (single-flight). On upstream
// failure it serves the last good snapshot for some hours instead of erroring,
// so client retries can never turn into an open-meteo hammering loop.
func (s *WeatherService) GetWeather(ctx context.Context) (*WeatherData, error) {
	data, fetchedAt, cached := s.loadCache()
	if cached && time.Since(fetchedAt) < weatherFreshTTL {
		return s.asOf(data, fetchedAt, time.Now()), nil
	}

	s.fetchMu.Lock()
	defer s.fetchMu.Unlock()

	// Another caller may have refreshed while we waited for the lock.
	data, fetchedAt, cached = s.loadCache()
	if cached && time.Since(fetchedAt) < weatherFreshTTL {
		return s.asOf(data, fetchedAt, time.Now()), nil
	}

	usable := cached && time.Since(fetchedAt) < weatherUsableFor
	if time.Since(s.failedAt) < 30*time.Second {
		if usable {
			return s.asOf(data, fetchedAt, time.Now()), nil
		}
		return nil, s.failure
	}
	started := time.Now()
	fresh, err := s.fetch(ctx)
	if errors.Is(err, ErrNoLocation) {
		return nil, err
	}
	if err != nil {
		if time.Since(started) > time.Second {
			// Nobody else has to wait for a service that does not answer.
			s.failedAt, s.failure = time.Now(), err
		}
		if usable {
			logs.Warnf("weather: refresh failed, serving stale snapshot from %s: %v", fetchedAt.Format(time.RFC3339), err)
			return s.asOf(data, fetchedAt, time.Now()), nil
		}
		return nil, err
	}
	return s.asOf(fresh, time.Now(), time.Now()), nil
}

// asOf is what a snapshot says about a later moment: without the hours and days
// that are over, and with the forecast for this hour in place of an old reading.
// Every time gets the offset of the household, so any device reads it right.
func (s *WeatherService) asOf(snapshot *WeatherData, fetchedAt, now time.Time) *WeatherData {
	data := *snapshot
	now = now.In(s.tzLocation)
	today := now.Format(time.DateOnly)

	data.Daily = make([]DailyForecast, 0, len(snapshot.Daily))
	for _, day := range snapshot.Daily {
		if day.Date >= today {
			day.Sunrise, day.Sunset, day.Dusk = s.withOffset(day.Sunrise), s.withOffset(day.Sunset), s.withOffset(day.Dusk)
			data.Daily = append(data.Daily, day)
		}
	}
	data.Sunrise, data.Sunset, data.Dusk = s.withOffset(data.Sunrise), s.withOffset(data.Sunset), s.withOffset(data.Dusk)
	if len(data.Daily) > 0 && fetchedAt.In(s.tzLocation).Format(time.DateOnly) != today {
		day := data.Daily[0]
		data.High, data.Low, data.UVIndex, data.PrecipProb = day.High, day.Low, day.UVIndex, day.PrecipProb
		data.Sunrise, data.Sunset, data.Dusk = day.Sunrise, day.Sunset, day.Dusk
	}

	data.Hourly = make([]HourlyWeather, 0, len(snapshot.Hourly))
	for _, hour := range snapshot.Hourly {
		at, err := s.localTime(hour.Time)
		if err != nil || !at.Add(time.Hour).After(now) {
			continue
		}
		hour.Time = at.Format(time.RFC3339)
		data.Hourly = append(data.Hourly, hour)
	}
	if len(data.Hourly) > 0 && now.Sub(fetchedAt) > time.Hour {
		hour := data.Hourly[0]
		data.Temperature, data.FeelsLike, data.Condition = hour.Temperature, hour.FeelsLike, hour.Condition
		data.Humidity, data.WindSpeed = hour.Humidity, hour.WindSpeed
	}
	return &data
}

func (s *WeatherService) localTime(value string) (time.Time, error) {
	return time.ParseInLocation("2006-01-02T15:04", value, s.tzLocation)
}

func (s *WeatherService) withOffset(value string) string {
	at, err := s.localTime(value)
	if err != nil {
		return value
	}
	return at.Format(time.RFC3339)
}

// Refresh forces an upstream fetch and updates the cache; used by the
// background scheduler so the cache is warm before any page asks for it.
func (s *WeatherService) Refresh(ctx context.Context) error {
	s.fetchMu.Lock()
	defer s.fetchMu.Unlock()
	_, err := s.fetch(ctx)
	return err
}

func (s *WeatherService) loadCache() (*WeatherData, time.Time, bool) {
	var content string
	if err := s.db.QueryRow(`SELECT content FROM ai_cache WHERE cache_key = ?`, weatherCacheKey).Scan(&content); err != nil || content == "" {
		return nil, time.Time{}, false
	}
	var data WeatherData
	if err := json.Unmarshal([]byte(content), &data); err != nil {
		return nil, time.Time{}, false
	}
	if data.Units == "" {
		data.Units = "imperial"
	}
	if data.Units != LoadDisplay(s.db).Units {
		return nil, time.Time{}, false
	}
	fetchedAt, err := time.Parse(time.RFC3339, data.FetchedAt)
	if err != nil {
		return &data, time.Time{}, true
	}
	return &data, fetchedAt, true
}

func (s *WeatherService) fetch(ctx context.Context) (*WeatherData, error) {
	lat, lon := s.userLocation()
	return s.fetchAt(ctx, lat, lon)
}

// Check asks for the forecast of a place that need not be saved.
func (s *WeatherService) Check(ctx context.Context, lat, lon float64) error {
	_, err := s.fetchAt(ctx, lat, lon)
	return err
}

func (s *WeatherService) fetchAt(ctx context.Context, lat, lon float64) (*WeatherData, error) {
	if lat == 0 && lon == 0 {
		return nil, ErrNoLocation
	}

	units := LoadDisplay(s.db).Units
	// Open-Meteo sends visibility in feet with inches, and in meters otherwise.
	unitQuery, visibilityUnit := "&temperature_unit=fahrenheit&windspeed_unit=mph&precipitation_unit=inch", 5280.0
	if units == "metric" {
		unitQuery, visibilityUnit = "&temperature_unit=celsius&windspeed_unit=kmh&precipitation_unit=mm", 1000.0
	}
	forecastURL := fmt.Sprintf(
		"%s/v1/forecast?latitude=%.4f&longitude=%.4f"+
			"&current_weather=true"+
			"&hourly=temperature_2m,apparent_temperature,precipitation,precipitation_probability,weathercode,relativehumidity_2m,windspeed_10m,dewpoint_2m,visibility,surface_pressure"+
			"&daily=temperature_2m_max,temperature_2m_min,uv_index_max,precipitation_probability_max,precipitation_sum,weathercode,sunrise,sunset"+
			"%s&timezone=%s&forecast_days=7",
		s.baseURL,
		lat, lon,
		unitQuery,
		url.QueryEscape(s.tzLocation.String()),
	)

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, forecastURL, nil)
	if err != nil {
		return nil, err
	}

	resp, err := s.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("weather fetch failed: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(resp.Body)
		return nil, fmt.Errorf("open-meteo returned %d: %s", resp.StatusCode, string(body))
	}

	var omResp openMeteoResponse
	if err := json.NewDecoder(resp.Body).Decode(&omResp); err != nil {
		return nil, fmt.Errorf("decode weather: %w", err)
	}

	data := &WeatherData{
		Units:         units,
		Temperature:   omResp.CurrentWeather.Temperature,
		Condition:     weatherCodeToCondition(omResp.CurrentWeather.WeatherCode),
		WindSpeed:     omResp.CurrentWeather.WindSpeed,
		WindDirection: omResp.CurrentWeather.WindDirection,
		FetchedAt:     time.Now().In(s.tzLocation).Format(time.RFC3339),
	}

	if len(omResp.Daily.TemperatureMax) > 0 {
		data.High = omResp.Daily.TemperatureMax[0]
	}
	if len(omResp.Daily.TemperatureMin) > 0 {
		data.Low = omResp.Daily.TemperatureMin[0]
	}
	if len(omResp.Daily.UVIndexMax) > 0 {
		data.UVIndex = omResp.Daily.UVIndexMax[0]
	}
	if len(omResp.Daily.PrecipProb) > 0 {
		data.PrecipProb = omResp.Daily.PrecipProb[0]
	}
	if len(omResp.Daily.Sunrise) > 0 {
		data.Sunrise = omResp.Daily.Sunrise[0]
	}
	if len(omResp.Daily.Sunset) > 0 {
		data.Sunset = omResp.Daily.Sunset[0]
		data.Dusk = estimateDusk(omResp.Daily.Sunset[0], s.tzLocation)
	}

	// Find current hour index for feels-like, humidity, dew point, etc.
	now := time.Now().In(s.tzLocation)
	currentHourStr := now.Format("2006-01-02T15") + ":00"
	for i, t := range omResp.Hourly.Time {
		if t == currentHourStr {
			if i < len(omResp.Hourly.ApparentTemp) {
				data.FeelsLike = omResp.Hourly.ApparentTemp[i]
			}
			if i < len(omResp.Hourly.Humidity) {
				data.Humidity = omResp.Hourly.Humidity[i]
			}
			if i < len(omResp.Hourly.DewPoint) {
				data.DewPoint = omResp.Hourly.DewPoint[i]
			}
			if i < len(omResp.Hourly.Visibility) {
				data.Visibility = omResp.Hourly.Visibility[i] / visibilityUnit
			}
			if i < len(omResp.Hourly.Pressure) {
				data.Pressure = omResp.Hourly.Pressure[i]
			}
			break
		}
	}

	// Hourly forecast (next 24h)
	for i, t := range omResp.Hourly.Time {
		hourTime, err := time.ParseInLocation("2006-01-02T15:04", t, s.tzLocation)
		if err != nil {
			continue
		}
		if hourTime.Before(now.Add(-1*time.Hour)) || i >= len(omResp.Hourly.Temperature) {
			continue
		}
		if hourTime.After(now.Add(25 * time.Hour)) {
			break
		}
		hw := HourlyWeather{
			Time:        t,
			Temperature: omResp.Hourly.Temperature[i],
		}
		if i < len(omResp.Hourly.ApparentTemp) {
			hw.FeelsLike = omResp.Hourly.ApparentTemp[i]
		}
		if i < len(omResp.Hourly.Precipitation) {
			hw.Precipitation = omResp.Hourly.Precipitation[i]
		}
		if i < len(omResp.Hourly.PrecipProb) {
			hw.PrecipProb = omResp.Hourly.PrecipProb[i]
		}
		if i < len(omResp.Hourly.Humidity) {
			hw.Humidity = omResp.Hourly.Humidity[i]
		}
		if i < len(omResp.Hourly.WindSpeed) {
			hw.WindSpeed = omResp.Hourly.WindSpeed[i]
		}
		if i < len(omResp.Hourly.WeatherCode) {
			hw.WeatherCode = omResp.Hourly.WeatherCode[i]
			hw.Condition = weatherCodeToCondition(hw.WeatherCode)
		}
		data.Hourly = append(data.Hourly, hw)
	}

	// 7-day forecast
	for i, d := range omResp.Daily.Time {
		df := DailyForecast{Date: d}
		if i < len(omResp.Daily.TemperatureMax) {
			df.High = omResp.Daily.TemperatureMax[i]
		}
		if i < len(omResp.Daily.TemperatureMin) {
			df.Low = omResp.Daily.TemperatureMin[i]
		}
		if i < len(omResp.Daily.WeatherCode) {
			df.Condition = weatherCodeToCondition(omResp.Daily.WeatherCode[i])
		}
		if i < len(omResp.Daily.PrecipProb) {
			df.PrecipProb = omResp.Daily.PrecipProb[i]
		}
		if i < len(omResp.Daily.PrecipSum) {
			df.PrecipSum = omResp.Daily.PrecipSum[i]
		}
		if i < len(omResp.Daily.UVIndexMax) {
			df.UVIndex = omResp.Daily.UVIndexMax[i]
		}
		if i < len(omResp.Daily.Sunrise) {
			df.Sunrise = omResp.Daily.Sunrise[i]
		}
		if i < len(omResp.Daily.Sunset) {
			df.Sunset = omResp.Daily.Sunset[i]
			df.Dusk = estimateDusk(omResp.Daily.Sunset[i], s.tzLocation)
		}
		data.Daily = append(data.Daily, df)
	}

	if aq, err := s.fetchAirQuality(ctx, lat, lon); err == nil {
		data.AirQuality = aq
	}

	if cacheData, err := json.Marshal(data); err == nil {
		s.db.Exec(`INSERT OR REPLACE INTO ai_cache (id, cache_key, content, expires_at) VALUES (?, ?, ?, ?)`,
			weatherCacheKey, weatherCacheKey, string(cacheData), time.Now().UTC().Add(24*time.Hour).Format(time.RFC3339))
		// Clean up per-hour cache rows from the previous scheme.
		s.db.Exec(`DELETE FROM ai_cache WHERE cache_key LIKE 'weather:%' AND cache_key != ?`, weatherCacheKey)
	}

	return data, nil
}

func estimateDusk(sunset string, loc *time.Location) string {
	t, err := time.ParseInLocation("2006-01-02T15:04", sunset, loc)
	if err != nil {
		return ""
	}
	return t.Add(30 * time.Minute).Format("2006-01-02T15:04")
}

type airQualityResponse struct {
	Current struct {
		AQI  *int     `json:"us_aqi"`
		PM25 *float64 `json:"pm2_5"`
		PM10 *float64 `json:"pm10"`
		Dust *float64 `json:"dust"`
	} `json:"current"`
}

func (s *WeatherService) fetchAirQuality(ctx context.Context, lat, lon float64) (*AirQuality, error) {
	url := fmt.Sprintf(
		"%s/v1/air-quality?latitude=%.4f&longitude=%.4f&current=us_aqi,pm2_5,pm10,dust",
		s.airBaseURL,
		lat, lon,
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("air quality API returned %d", resp.StatusCode)
	}

	var aqResp airQualityResponse
	if err := json.NewDecoder(resp.Body).Decode(&aqResp); err != nil {
		return nil, err
	}

	aqi := 0
	if aqResp.Current.AQI != nil {
		aqi = *aqResp.Current.AQI
	}
	aq := &AirQuality{
		AQI:   aqi,
		Level: aqiLevel(aqi),
	}
	if aqResp.Current.PM25 != nil {
		aq.PM25 = *aqResp.Current.PM25
	}
	if aqResp.Current.PM10 != nil {
		aq.PM10 = *aqResp.Current.PM10
	}
	if aqResp.Current.Dust != nil {
		aq.Dust = *aqResp.Current.Dust
	}
	return aq, nil
}

func aqiLevel(aqi int) string {
	switch {
	case aqi <= 50:
		return "Good"
	case aqi <= 100:
		return "Moderate"
	case aqi <= 150:
		return "Unhealthy for Sensitive"
	case aqi <= 200:
		return "Unhealthy"
	case aqi <= 300:
		return "Very Unhealthy"
	default:
		return "Hazardous"
	}
}

func weatherCodeToCondition(code int) string {
	switch {
	case code == 0:
		return "Clear"
	case code <= 3:
		return "Partly Cloudy"
	case code <= 48:
		return "Foggy"
	case code <= 55:
		return "Drizzle"
	case code <= 57:
		return "Freezing Drizzle"
	case code <= 65:
		return "Rain"
	case code <= 67:
		return "Freezing Rain"
	case code <= 75:
		return "Snow"
	case code == 77:
		return "Snow Grains"
	case code <= 82:
		return "Showers"
	case code <= 86:
		return "Snow Showers"
	case code == 95:
		return "Thunderstorm"
	case code <= 99:
		return "Thunderstorm with Hail"
	default:
		return "Unknown"
	}
}
