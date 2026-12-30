package service

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Display is how a household reads times, weather and money.
type Display struct {
	Units          string `json:"units"`     // imperial or metric
	Clock          string `json:"clock"`     // 12 or 24
	WeekStart      string `json:"weekStart"` // sunday, monday or saturday
	CurrencySymbol string `json:"currencySymbol"`
}

type rowQuerier interface {
	QueryRow(query string, args ...any) *sql.Row
}

func settingText(q rowQuerier, key string) string {
	var raw, value string
	if q.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, key).Scan(&raw) != nil {
		return ""
	}
	if json.Unmarshal([]byte(raw), &value) != nil {
		return raw
	}
	return strings.TrimSpace(value)
}

func settingOr(q rowQuerier, key, fallback string) string {
	if value := settingText(q, key); value != "" {
		return value
	}
	return fallback
}

func LoadDisplay(q rowQuerier) Display {
	return Display{
		Units:          settingOr(q, "display_units", "imperial"),
		Clock:          settingOr(q, "display_clock", "12"),
		WeekStart:      settingOr(q, "display_week_start", "sunday"),
		CurrencySymbol: settingOr(q, "display_currency_symbol", "$"),
	}
}

// Timezone is the household's own choice, or fallback when none is saved.
func Timezone(q rowQuerier, fallback string) string {
	value := settingText(q, "display_timezone")
	if _, err := time.LoadLocation(value); value == "" || err != nil {
		return fallback
	}
	return value
}

// CheckDisplaySetting refuses a value the pages could not show. An empty value
// goes back to the default.
func CheckDisplaySetting(key, value string) error {
	choices := map[string][]string{
		"display_units":      {"imperial", "metric"},
		"display_clock":      {"12", "24"},
		"display_week_start": {"sunday", "monday", "saturday"},
		"display_christmas":  {"on", "off"},
	}[key]
	switch {
	case value == "":
		return nil
	case key == "display_timezone":
		if _, err := time.LoadLocation(value); err != nil {
			return fmt.Errorf("%q is not a known timezone; use a name like Europe/Paris", value)
		}
	case key == "display_currency_symbol":
		if utf8.RuneCountInString(value) > 4 {
			return fmt.Errorf("a currency symbol can be at most 4 characters")
		}
	case choices != nil:
		for _, choice := range choices {
			if value == choice {
				return nil
			}
		}
		return fmt.Errorf("choose one of %s", strings.Join(choices, ", "))
	}
	return nil
}

func moneyText(q rowQuerier, cents int) string {
	sign := ""
	if cents < 0 {
		sign, cents = "−", -cents
	}
	whole := strconv.Itoa(cents / 100)
	for at := len(whole) - 3; at > 0; at -= 3 {
		whole = whole[:at] + "," + whole[at:]
	}
	return fmt.Sprintf("%s%s%s.%02d", sign, LoadDisplay(q).CurrencySymbol, whole, cents%100)
}
