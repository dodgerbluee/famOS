package api

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

// serviceChecks are what the Test button asks each service, with the values it
// gets and nothing from the database.
type serviceChecks struct {
	weather *service.WeatherService
	gatus   *service.GatusService
	seerr   *service.SeerrService
	vikunja *service.VikunjaService
}

// addressOf names the setting that says where a service is.
var addressOf = map[string]string{"weather": "location_lat", "frigate": "frigate_url", "gatus": "gatus_url", "seerr": "seerr_url", "vikunja": "vikunja_url"}

// Test tries the values in a form without saving them. What the form leaves out
// is taken from the saved settings, except a key for another server.
func (h *SettingsHandler) Test(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "service")
	address, known := addressOf[name]
	if !known {
		writeError(w, http.StatusNotFound, "there is no such service")
		return
	}
	var typed map[string]string
	if err := readJSON(r, &typed); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	for key, value := range typed {
		if err := checkSetting(key, value); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}
	value := func(key string) string {
		if given, ok := typed[key]; ok && !(isSecretSetting(key) && given == secretMask) {
			return strings.TrimSpace(given)
		}
		return strings.TrimSpace(h.getSetting(key))
	}
	if value(address) == "" {
		writeError(w, http.StatusBadRequest, "fill in the address first")
		return
	}
	for _, secret := range keysOf[address] {
		if given, ok := typed[secret]; ok && given != secretMask {
			continue
		}
		if err := service.CheckKeptKey(h.getSetting(secret), h.getSetting(address), value(address)); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	var err error
	said := "It answers"
	switch name {
	case "weather":
		lat, _ := strconv.ParseFloat(value("location_lat"), 64)
		lon, _ := strconv.ParseFloat(value("location_lon"), 64)
		said, err = "The forecast arrived", h.checks.weather.Check(r.Context(), lat, lon)
	case "frigate":
		client := frigate.NewClient("")
		client.Configure(value("frigate_url"), value("frigate_username"), value("frigate_password"), value("frigate_proxy_secret"))
		if said = "Frigate answers"; !client.Available(r.Context()) {
			err = errors.New("Frigate does not answer at this address, or refuses the login or secret")
		}
	case "gatus":
		said, err = "Gatus answers", h.checks.gatus.Check(r.Context(), value("gatus_url"))
	case "seerr":
		said, err = "It answers and accepts the key", h.checks.seerr.Check(r.Context(), value("seerr_url"), value("seerr_api_key"))
	case "vikunja":
		said, err = "Vikunja answers and accepts the token", h.checks.vikunja.Check(r.Context(), value("vikunja_url"), value("vikunja_api_key"))
	}
	if err != nil {
		logs.Warnf("test of %s: %v", name, err)
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "msg": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "msg": said})
}
