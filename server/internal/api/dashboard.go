package api

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/ai"
	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"golang.org/x/sync/errgroup"
)

type DashboardHandler struct {
	db       *db.DB
	registry *oauth.Registry
	cash     *service.CashService
	cal      *service.CalendarService
	chores   *service.ChoreTemplateService
	weather  *service.WeatherService
	ai       *ai.Engine
	gatus    *service.GatusService
	seerr    *service.SeerrService
	currency *service.CurrencyService
	location *time.Location
}

type DashboardEvent struct {
	ID                  string `json:"id"`
	SourceID            string `json:"sourceId"`
	ExternalID          string `json:"externalId"`
	Title               string `json:"title"`
	Description         string `json:"description"`
	RecurrenceRule      string `json:"recurrenceRule"`
	Location            string `json:"location"`
	StartAt             string `json:"startAt"`
	EndAt               string `json:"endAt"`
	AllDay              bool   `json:"allDay"`
	SourceColor         string `json:"sourceColor"`
	SourceName          string `json:"sourceName"`
	SourceCalendarName  string `json:"sourceCalendarName"`
	SourceCalendarColor string `json:"sourceCalendarColor"`
	SourceType          string `json:"sourceType"`
	Editable            bool   `json:"editable"`
}

type DashboardResponse struct {
	Settings       map[string]string                 `json:"settings"`
	Accounts       []service.AccountWithMember       `json:"accounts"`
	Events         []DashboardEvent                  `json:"events"`
	ChoreTemplates []service.ChoreTemplateWithStatus `json:"choreTemplates"`
	Family         []FamilyMember                    `json:"family"`
	Weather        any                               `json:"weather"`
	Briefing       *ai.DailyBriefing                 `json:"briefing"`
	Gatus          *service.GatusStatus              `json:"gatus"`
	Seerr          *service.SeerrStatus              `json:"seerr"`
	AI             map[string]any                    `json:"ai"`
	Errors         map[string]string                 `json:"errors"`
}

// statusWait is how long the family's day may wait for a status card. The card
// asks again by itself.
const statusWait = 300 * time.Millisecond

func (h *DashboardHandler) Get(w http.ResponseWriter, r *http.Request) {
	resp := DashboardResponse{
		Accounts:       []service.AccountWithMember{},
		Events:         []DashboardEvent{},
		ChoreTemplates: []service.ChoreTemplateWithStatus{},
		Family:         []FamilyMember{},
		Errors:         map[string]string{},
		AI: map[string]any{
			"provider":  h.ai.ProviderName(),
			"available": false,
		},
	}

	settings, err := loadSettingsMap(h.db, h.currency)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load settings")
		return
	}
	hideServiceSettings(settings, auth.UserFromContext(r.Context()))
	resp.Settings = settings
	user := auth.UserFromContext(r.Context())
	may := func(permission string) bool { return auth.HasPermission(user, permission) }

	var mu sync.Mutex
	// Kids and wall screens read this too, so the details, which can name servers
	// inside the home, only go to the log.
	setErr := func(key string, err error) {
		msg := "unavailable right now"
		if errors.Is(err, service.ErrNoLocation) {
			msg = err.Error()
		} else if !errors.Is(err, service.ErrNoGatus) && !errors.Is(err, service.ErrNoSeerr) {
			logs.Warnf("dashboard %s: %v", key, err)
		}
		mu.Lock()
		resp.Errors[key] = msg
		mu.Unlock()
	}

	g, ctx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		if !may("sanders_cash.view") {
			return nil
		}
		accounts, err := h.cash.ListAccounts()
		if err != nil {
			setErr("accounts", err)
			return nil
		}
		mu.Lock()
		if accounts != nil {
			resp.Accounts = accounts
		}
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		if !may("calendar.view") {
			return nil
		}
		now := time.Now().In(h.location)
		start := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, h.location).AddDate(0, 0, -7)
		end := start.AddDate(0, 1, 14)
		events, err := h.cal.GetEvents(start, end)
		if err != nil {
			setErr("events", err)
			return nil
		}
		out := make([]DashboardEvent, 0, len(events))
		for _, ev := range events {
			out = append(out, DashboardEvent{
				ID:                  ev.ID,
				SourceID:            ev.SourceID,
				ExternalID:          ev.ExternalID,
				Title:               ev.Title,
				Description:         ev.Description,
				RecurrenceRule:      ev.RecurrenceRule,
				Location:            ev.Location,
				StartAt:             ev.StartAt,
				EndAt:               ev.EndAt,
				AllDay:              ev.AllDay,
				SourceColor:         ev.SourceColor,
				SourceName:          ev.SourceName,
				SourceCalendarName:  ev.SourceCalendarName,
				SourceCalendarColor: ev.SourceCalendarColor,
				SourceType:          ev.SourceType,
				Editable:            ev.Editable,
			})
		}
		mu.Lock()
		resp.Events = out
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		members, err := listFamilyMembers(h.db, h.registry)
		if err != nil {
			setErr("family", err)
			return nil
		}
		mu.Lock()
		resp.Family = members
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		if !may("chores.view") {
			return nil
		}
		cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		templates, err := h.chores.ListTemplatesWithStatus(cctx)
		if err != nil {
			setErr("choreTemplates", err)
			return nil
		}
		mu.Lock()
		if templates != nil {
			resp.ChoreTemplates = templates
		}
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
		defer cancel()
		weather, err := h.weather.GetWeather(cctx)
		if err != nil {
			setErr("weather", err)
			return nil
		}
		mu.Lock()
		resp.Weather = weather
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		if !maySeeBriefing(user) {
			return nil
		}
		briefing := h.ai.CachedBriefing()
		mu.Lock()
		resp.Briefing = briefing
		if briefing != nil {
			resp.AI["available"] = true
		}
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		cctx, cancel := context.WithTimeout(ctx, statusWait)
		defer cancel()
		status, err := h.gatus.GetStatus(cctx)
		if errors.Is(err, service.ErrStillLoading) {
			return nil
		}
		if err != nil {
			setErr("gatus", err)
			return nil
		}
		mu.Lock()
		resp.Gatus = status
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		cctx, cancel := context.WithTimeout(ctx, statusWait)
		defer cancel()
		status, err := h.seerr.GetRequests(cctx)
		if errors.Is(err, service.ErrStillLoading) {
			return nil
		}
		if err != nil {
			setErr("seerr", err)
			return nil
		}
		mu.Lock()
		resp.Seerr = status
		mu.Unlock()
		return nil
	})

	if err := g.Wait(); err != nil {
		logs.Warnf("dashboard: %v", err)
	}

	w.Header().Set("Cache-Control", "private, no-store")
	writeJSON(w, http.StatusOK, resp)
}

func listFamilyMembers(database *db.DB, registry *oauth.Registry) ([]FamilyMember, error) {
	connections, err := registry.Connections(database, "")
	if err != nil {
		return nil, err
	}
	rows, err := database.Query(`SELECT ` + familyMemberColumns + ` FROM family_members WHERE role != 'kiosk' ORDER BY sort_order, name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	members := []FamilyMember{}
	for rows.Next() {
		var m FamilyMember
		if err := rows.Scan(m.fields()...); err != nil {
			return nil, err
		}
		m.SingleSignOn = new(len(connections[m.ID]) > 0)
		members = append(members, m)
	}
	return members, rows.Err()
}
