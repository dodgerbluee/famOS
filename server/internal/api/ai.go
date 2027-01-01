package api

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/ai"
	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

type AIHandler struct {
	engine   *ai.Engine
	weather  *service.WeatherService
	cal      *service.CalendarService
	cash     *service.SandersCashService
	location *time.Location
}

func NewAIHandler(engine *ai.Engine, weather *service.WeatherService, cal *service.CalendarService, cash *service.SandersCashService, location *time.Location) *AIHandler {
	if location == nil {
		location = time.UTC
	}
	return &AIHandler{engine: engine, weather: weather, cal: cal, cash: cash, location: location}
}

func (h *AIHandler) GetStatus(w http.ResponseWriter, r *http.Request) {
	available := h.engine.IsAvailable(context.WithoutCancel(r.Context()))
	writeJSON(w, http.StatusOK, map[string]any{
		"provider":  h.engine.ProviderName(),
		"available": available,
	})
}

func (h *AIHandler) GetDailyBriefing(w http.ResponseWriter, r *http.Request) {
	h.generateDailyBriefing(w, r, false)
}

func (h *AIHandler) RegenerateDailyBriefing(w http.ResponseWriter, r *http.Request) {
	h.generateDailyBriefing(w, r, true)
}

// maySeeBriefing is true for someone who may see all that the summary is about:
// one text is written for the whole family from its calendar and balances.
func maySeeBriefing(user *auth.UserInfo) bool {
	return auth.HasPermission(user, "calendar.view") && auth.HasPermission(user, "sanders_cash.view")
}

func (h *AIHandler) generateDailyBriefing(w http.ResponseWriter, r *http.Request, refresh bool) {
	if !maySeeBriefing(auth.UserFromContext(r.Context())) {
		writeJSON(w, http.StatusOK, ai.DailyBriefing{Date: time.Now().In(h.location).Format(time.DateOnly)})
		return
	}
	// Fast path: a cached briefing never touches the provider. Generation
	// itself is single-flight inside the engine (shared with the scheduler).
	if !refresh {
		if b := h.engine.CachedBriefing(); b != nil {
			writeJSON(w, http.StatusOK, b)
			return
		}
		// Most households have no AI. That is no error: Home then writes its own line.
		if !h.engine.IsAvailable(context.WithoutCancel(r.Context())) {
			writeJSON(w, http.StatusOK, ai.DailyBriefing{Date: time.Now().In(h.location).Format(time.DateOnly)})
			return
		}
	}

	// Detached from the request: a browser reload or navigation must not
	// cancel the provider call mid-flight, which left nothing cached and
	// turned every retry into another doomed generation.
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	today := time.Now().In(h.location)
	start := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, h.location)
	end := start.Add(24 * time.Hour)

	events, _ := h.cal.GetEvents(start, end)
	eventsJSON, _ := json.Marshal(events)

	weatherData, _ := h.weather.GetWeather(ctx)
	weatherJSON, _ := json.Marshal(weatherData)

	accounts, _ := h.cash.ListAccounts()
	cashJSON, _ := json.Marshal(accounts)

	briefing, err := h.engine.GenerateDailyBriefing(ctx, string(eventsJSON), string(weatherJSON), string(cashJSON), refresh)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "could not write a summary right now")
		return
	}

	writeJSON(w, http.StatusOK, briefing)
}

func (h *AIHandler) GetWeatherInsight(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()

	weatherData, err := h.weather.GetWeather(ctx)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "could not read the weather")
		return
	}

	weatherJSON, _ := json.Marshal(weatherData)
	insight, err := h.engine.InterpretWeather(ctx, string(weatherJSON))
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "could not describe the weather right now")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"weather": weatherData,
		"insight": insight,
	})
}
