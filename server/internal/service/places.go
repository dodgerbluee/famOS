package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// Place is a town someone can choose for the weather.
type Place struct {
	Name string  `json:"name"`
	Lat  float64 `json:"lat"`
	Lon  float64 `json:"lon"`
}

// FindPlaces looks a town or postal code up at Open-Meteo, which also gives the weather.
func (s *WeatherService) FindPlaces(ctx context.Context, query string) ([]Place, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.placesBaseURL+"/v1/search?count=6&name="+url.QueryEscape(query), nil)
	if err != nil {
		return nil, err
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("open-meteo returned %d for a place search", resp.StatusCode)
	}
	var found struct {
		Results []struct {
			Name      string
			Admin1    string
			Country   string
			Latitude  float64
			Longitude float64
		}
	}
	if err := json.NewDecoder(resp.Body).Decode(&found); err != nil {
		return nil, err
	}
	places := []Place{}
	for _, r := range found.Results {
		parts := []string{r.Name}
		for _, part := range []string{r.Admin1, r.Country} {
			if part != "" && part != parts[len(parts)-1] {
				parts = append(parts, part)
			}
		}
		places = append(places, Place{Name: strings.Join(parts, ", "), Lat: r.Latitude, Lon: r.Longitude})
	}
	return places, nil
}

// ForgetWeather drops the saved weather, which is for the old location.
func ForgetWeather(tx *sql.Tx) error {
	_, err := tx.Exec(`DELETE FROM ai_cache WHERE cache_key = ?`, weatherCacheKey)
	return err
}
