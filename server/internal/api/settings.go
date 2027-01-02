package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/service"
	mqtt "github.com/eclipse/paho.mqtt.golang"
)

type SettingsHandler struct {
	timezone      string
	applyTimezone func()
	applyMQTT     func()
	db            *db.DB
	frigate       *frigate.Client
	currency      *service.CurrencyService
	vikunja       *service.VikunjaService
	hub           *Hub
	checks        serviceChecks
}

const secretMask = "********"

// isSecretSetting goes by name, so a new integration's credential is masked
// from the day it is added instead of after someone remembers to list it.
func isSecretSetting(key string) bool {
	for _, suffix := range []string{"_password", "_api_key", "_token", "_secret"} {
		if strings.HasSuffix(key, suffix) {
			return true
		}
	}
	return false
}

// keysOf names the keys that are sent to each address.
var keysOf = map[string][]string{
	"frigate_url": {"frigate_password", "frigate_proxy_secret"}, "mqtt_host": {"mqtt_password"}, "seerr_url": {"seerr_api_key"}, "vikunja_url": {"vikunja_api_key"},
}

func brokerAddress(host string) string {
	if host = strings.TrimSpace(host); host == "" {
		return ""
	}
	return "tcp://" + host
}

func (h *SettingsHandler) Get(w http.ResponseWriter, r *http.Request) {
	settings, err := loadSettingsMap(h.db, h.currency)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read or save the settings")
		return
	}
	hideServiceSettings(settings, auth.UserFromContext(r.Context()))
	writeJSON(w, http.StatusOK, settings)
}

// everydaySettings shape the pages everyone sees. The rest name services inside
// the home, so only people who may open Settings get them.
var everydaySettings = map[string]bool{
	"family_name": true, "currency_name": true, "currency_name_resolved": true, "sanders_cash_presets": true,
	"screensaver_timeout": true, "screensaver_style": true, "camera_order": true, "camera_fit_modes": true,
	"display_units": true, "display_clock": true, "display_week_start": true, "display_currency_symbol": true, "display_timezone": true, "display_christmas": true,
	"home_photo": true, "home_photo_sky": true,
}

var serviceSettings = map[string]bool{
	"frigate_url": true, "frigate_username": true, "frigate_password": true, "frigate_proxy_secret": true, "frigate_open_url": true,
	"mqtt_host": true, "mqtt_port": true, "mqtt_username": true, "mqtt_password": true,
	"mqtt_discovery_prefix": true, "mqtt_base_topic": true, "mqtt_client_id": true,
	"motion_alert_labels": true, "motion_alert_cameras": true, "location_lat": true, "location_lon": true,
	"gatus_url": true, "seerr_url": true, "seerr_api_key": true,
	"vikunja_url": true, "vikunja_api_key": true, "vikunja_excluded_projects": true, "vikunja_family_project_id": true,
}

func checkSetting(key, value string) error {
	if !everydaySettings[key] && !serviceSettings[key] {
		return fmt.Errorf("there is no setting named %q", key)
	}
	if len(value) > 100_000 {
		return errors.New("that is too long")
	}
	switch key {
	case "family_name":
		return cleanTitle(&value, "a family name")
	case "location_lat", "location_lon":
		limit := map[string]float64{"location_lat": 90, "location_lon": 180}[key]
		if degrees, err := strconv.ParseFloat(strings.TrimSpace(value), 64); value != "" && (err != nil || !(math.Abs(degrees) <= limit)) {
			return fmt.Errorf("that must be a number from -%g to %g", limit, limit)
		}
	case "screensaver_timeout":
		if seconds, err := strconv.Atoi(value); value != "" && (err != nil || seconds < 0 || seconds > 86400) {
			return errors.New("the screensaver time must be from 0 to 86400 seconds, which is a day")
		}
	case "screensaver_style":
		if value != "" && value != "photos" && value != "clock" {
			return errors.New("the screensaver shows photos or a clock")
		}
	case "home_photo":
		if value != "" && !countdownPhotoPath.MatchString(value) {
			return errors.New("choose a photo that was uploaded here")
		}
	case "home_photo_sky":
		if value != "" && value != "all" && value != "some" && value != "little" {
			return errors.New("the sky above the house is all, some or little")
		}
	case "frigate_url", "frigate_open_url", "gatus_url", "seerr_url", "vikunja_url":
		if parsed, err := url.Parse(strings.TrimSpace(value)); value != "" && (err != nil || parsed.Host == "" || parsed.Scheme != "http" && parsed.Scheme != "https") {
			return errors.New("the address must start with https:// or http://")
		}
	case "mqtt_port":
		if port, err := strconv.Atoi(value); value != "" && (err != nil || port < 1 || port > 65535) {
			return errors.New("the MQTT port must be a number from 1 to 65535")
		}
	}
	return nil
}

func hideServiceSettings(settings map[string]string, user *auth.UserInfo) {
	if user != nil && auth.HasPermission(user, "settings.view") {
		return
	}
	for key := range settings {
		if !everydaySettings[key] {
			delete(settings, key)
		}
	}
}

func loadSettingsMap(database *db.DB, currency *service.CurrencyService) (map[string]string, error) {
	rows, err := database.Query("SELECT key, value FROM app_settings")
	if err != nil {
		return nil, err
	}
	settings := map[string]string{}
	for rows.Next() {
		var key, raw string
		if err := rows.Scan(&key, database.Secret(&raw)); err != nil {
			continue
		}
		var s string
		if err := json.Unmarshal([]byte(raw), &s); err != nil {
			s = raw
		}
		if isSecretSetting(key) && s != "" {
			s = secretMask
		}
		settings[key] = s
	}
	rows.Close()

	var familyName string
	database.QueryRow(`SELECT name FROM families LIMIT 1`).Scan(&familyName)
	settings["family_name"] = familyName

	if currency != nil {
		settings["currency_name_resolved"] = currency.GetCurrencyName()
	}

	return settings, nil
}

func (h *SettingsHandler) Update(w http.ResponseWriter, r *http.Request) {
	var updates map[string]string
	if err := readJSON(r, &updates); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	for key, value := range updates {
		if err := errors.Join(checkSetting(key, value), service.CheckDisplaySetting(key, value)); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	for address, secrets := range keysOf {
		next, changed := updates[address]
		if !changed {
			continue
		}
		before := h.getSetting(address)
		if address == "mqtt_host" {
			before, next = brokerAddress(before), brokerAddress(next)
		}
		for _, secret := range secrets {
			if key, given := updates[secret]; given && key != secretMask {
				continue
			}
			if err := service.CheckKeptKey(h.getSetting(secret), before, next); err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
		}
	}

	tx, err := h.db.Begin()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read or save the settings")
		return
	}
	defer tx.Rollback()

	for key, value := range updates {
		if isSecretSetting(key) && value == secretMask {
			continue
		}
		if key == "family_name" {
			_, err := tx.Exec(`UPDATE families SET name = ? WHERE id = (SELECT id FROM families LIMIT 1)`, value)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "could not read or save the settings")
				return
			}
			continue
		}
		if key == "display_timezone" && value != "" {
			if err := service.SaveTimezone(tx, h.timezone, value); err != nil {
				writeError(w, http.StatusInternalServerError, "could not save the timezone")
				return
			}
			continue
		}
		encoded, _ := json.Marshal(value)
		if isSecretSetting(key) {
			encoded = []byte(h.db.Seal(string(encoded)))
		}
		_, err := tx.Exec(
			"INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
			key, string(encoded),
		)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not read or save the settings")
			return
		}
	}

	_, latitude := updates["location_lat"]
	_, longitude := updates["location_lon"]
	if latitude || longitude {
		if err := service.ForgetWeather(tx); err != nil {
			writeError(w, http.StatusInternalServerError, "could not read or save the settings")
			return
		}
	}
	if err := tx.Commit(); err != nil {
		writeError(w, http.StatusInternalServerError, "could not read or save the settings")
		return
	}

	if _, changed := updates["display_timezone"]; changed && h.applyTimezone != nil {
		h.applyTimezone()
	}
	for key := range updates {
		if strings.HasPrefix(key, "mqtt_") && h.applyMQTT != nil {
			h.applyMQTT()
			break
		}
	}
	h.hub.Broadcast("settings_updated", nil)
	h.reloadFrigate()
	if h.vikunja != nil {
		if _, ok := updates["vikunja_url"]; ok {
			h.vikunja.InvalidateConfig()
		}
		if _, ok := updates["vikunja_api_key"]; ok {
			h.vikunja.InvalidateConfig()
		}
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (h *SettingsHandler) TestMQTT(w http.ResponseWriter, r *http.Request) {
	var payload struct {
		Host     string `json:"host"`
		Port     string `json:"port"`
		Username string `json:"username"`
		Password string `json:"password"`
		ClientID string `json:"clientId"`
	}
	if err := readJSON(r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if payload.Password == secretMask {
		payload.Password = h.getSetting("mqtt_password")
		if err := service.CheckKeptKey(payload.Password, brokerAddress(h.getSetting("mqtt_host")), brokerAddress(payload.Host)); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	if payload.Host == "" {
		writeError(w, http.StatusBadRequest, "MQTT host is required")
		return
	}

	port := 1883
	if payload.Port != "" {
		parsed, err := strconv.Atoi(payload.Port)
		if err != nil || parsed <= 0 {
			writeError(w, http.StatusBadRequest, "MQTT port must be a valid number")
			return
		}
		port = parsed
	}

	clientID := payload.ClientID
	if clientID == "" {
		clientID = "horizon-test-" + strconv.FormatInt(time.Now().UnixNano(), 10)
	}

	opts := mqtt.NewClientOptions().
		AddBroker("tcp://" + payload.Host + ":" + strconv.Itoa(port)).
		SetClientID(clientID).
		SetConnectTimeout(5 * time.Second)
	if payload.Username != "" {
		opts.SetUsername(payload.Username)
		opts.SetPassword(payload.Password)
	}

	client := mqtt.NewClient(opts)
	token := client.Connect()
	if !token.WaitTimeout(6 * time.Second) {
		writeError(w, http.StatusGatewayTimeout, "MQTT connection timed out")
		return
	}
	if err := token.Error(); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	client.Disconnect(250)

	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "msg": "Connected successfully"})
}

func (h *SettingsHandler) reloadFrigate() {
	if h.frigate == nil {
		return
	}
	address := h.getSetting("frigate_url")
	user := h.getSetting("frigate_username")
	pass := h.getSetting("frigate_password")
	if pass == secretMask {
		pass = ""
	}
	h.frigate.Configure(address, user, pass, h.getSetting("frigate_proxy_secret"))
}

func (h *SettingsHandler) getSetting(key string) string {
	var raw string
	err := h.db.QueryRow("SELECT value FROM app_settings WHERE key = ?", key).Scan(h.db.Secret(&raw))
	if err != nil {
		return ""
	}
	var s string
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		return raw
	}
	return s
}
