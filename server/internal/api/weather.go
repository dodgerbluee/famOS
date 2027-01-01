package api

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

type WeatherHandler struct {
	svc *service.WeatherService
}

func NewWeatherHandler(svc *service.WeatherService) *WeatherHandler {
	return &WeatherHandler{svc: svc}
}

func (h *WeatherHandler) GetWeather(w http.ResponseWriter, r *http.Request) {
	data, err := h.svc.GetWeather(r.Context())
	if errors.Is(err, service.ErrNoLocation) {
		writeError(w, http.StatusNotFound, err.Error())
		return
	}
	if err != nil {
		logs.Warnf("weather: %v", err)
		writeError(w, http.StatusBadGateway, "the weather service is not answering")
		return
	}
	writeJSON(w, http.StatusOK, data)
}

func (h *WeatherHandler) FindPlaces(w http.ResponseWriter, r *http.Request) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if length := utf8.RuneCountInString(query); length < 2 || length > 100 {
		writeError(w, http.StatusBadRequest, "type the name of a town or a postal code")
		return
	}
	places, err := h.svc.FindPlaces(r.Context(), query)
	if err != nil {
		logs.Warnf("place search: %v", err)
		writeError(w, http.StatusBadGateway, "the place search is not answering; you can type the coordinates instead")
		return
	}
	writeJSON(w, http.StatusOK, places)
}
