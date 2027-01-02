package api

import (
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/ai"
	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/background"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/oauth"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/dodgerbluee/famOS/server/internal/version"
	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/cors"
)

type Services struct {
	Calendar       *service.CalendarService
	Cash           *service.CashService
	Rewards        *service.RewardsService
	Weather        *service.WeatherService
	AI             *ai.Engine
	Frigate        *frigate.Client
	Vikunja        *service.VikunjaService
	Currency       *service.CurrencyService
	ChoreTemplates *service.ChoreTemplateService
	Activity       *service.ActivityService
	// ApplyTimezone starts the parts that depend on the timezone again.
	ApplyTimezone func()
	// ApplyMQTT connects to the alert broker again if its settings changed.
	ApplyMQTT func()
}

func NewServices(database *db.DB, cfg *config.Config) *Services {
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		loc = time.UTC
	}
	cash := service.NewCashService(database)
	vikunjaSvc := service.NewVikunjaService(database, loc)
	return &Services{
		Calendar:       service.NewCalendarService(database, loc),
		Cash:           cash,
		Rewards:        service.NewRewardsService(database),
		Weather:        service.NewWeatherService(database, cfg.LocationLat, cfg.LocationLon, cfg.Timezone),
		AI:             ai.NewEngine(cfg, database),
		Frigate:        frigate.NewClient(""),
		Vikunja:        vikunjaSvc,
		Currency:       service.NewCurrencyService(database),
		ChoreTemplates: service.NewChoreTemplateService(database, vikunjaSvc, loc),
		Activity:       service.NewActivityService(database, vikunjaSvc, loc),
	}
}

// oldCashAddress keeps pages working that were open during the update that renamed it.
func oldCashAddress(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if rest, ok := strings.CutPrefix(r.URL.Path, "/api/sanders-cash/"); ok {
			r.URL.Path, r.URL.RawPath = "/api/cash/"+rest, ""
		}
		next.ServeHTTP(w, r)
	})
}

// contentSecurityPolicy lets pages run only this app's own code. Pictures may
// come from elsewhere because album art is served by the music server.
const contentSecurityPolicy = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob: http: https:; media-src 'self' blob: data:; font-src 'self' data:; " +
	"connect-src 'self' ws: wss:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"

func NewRouter(database *db.DB, cfg *config.Config, svc *Services, hub *Hub, batchSvc *service.BatchService, scheduler *background.Scheduler) http.Handler {
	r := chi.NewRouter()

	r.Use(middleware.RequestLogger(requestLog{}))
	r.Use(middleware.Recoverer)
	r.Use(middleware.Compress(5, "text/html", "text/css", "application/javascript", "application/json", "image/svg+xml", "text/javascript"))
	r.Use(cors.Handler(cors.Options{
		AllowedOrigins:   []string{cfg.FrontendURL, "http://localhost:5173", "http://localhost:3000"},
		AllowedMethods:   []string{"GET", "POST", "PUT", "DELETE", "OPTIONS"},
		AllowedHeaders:   []string{"Accept", "Authorization", "Content-Type"},
		AllowCredentials: true,
		MaxAge:           300,
	}))

	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("Referrer-Policy", "same-origin")
			w.Header().Set("X-Frame-Options", "SAMEORIGIN")
			w.Header().Set("Content-Security-Policy", contentSecurityPolicy)
			if strings.HasPrefix(r.URL.Path, "/api/") || r.URL.Path == "/ws" {
				w.Header().Set("Cache-Control", "private, no-store")
			}
			next.ServeHTTP(w, r)
		})
	})

	r.Use(refuseOtherSites(cfg.FrontendURL))
	r.Use(oldCashAddress)

	// Handlers
	loc, err := time.LoadLocation(cfg.Timezone)
	if err != nil {
		loc = time.UTC
	}
	oauthReg := oauth.NewRegistry(database, cfg)
	oauthReg.Load()
	familyHandler := &FamilyHandler{registry: oauthReg, db: database, hub: hub, cash: svc.Cash, vikunja: svc.Vikunja, choreTemplates: svc.ChoreTemplates, logins: newSignInLimiter(cfg, database)}
	authHandler := &AuthHandler{db: database, cfg: cfg, vikunja: svc.Vikunja,
		logins: familyHandler.logins, applyTimezone: svc.ApplyTimezone}
	inviteHandler := NewInviteHandler(database, cfg, svc.Vikunja, familyHandler.logins)
	kioskHandler := NewKioskHandler(database, cfg)
	cashHandler := NewCashHandler(svc.Cash, hub, loc)
	rewardsHandler := NewRewardsHandler(svc.Rewards, svc.Cash, hub)
	calendarHandler := NewCalendarHandler(svc.Calendar, hub, loc)
	weatherHandler := NewWeatherHandler(svc.Weather)
	aiHandler := NewAIHandler(svc.AI, svc.Weather, svc.Calendar, svc.Cash, loc)
	camerasHandler := NewCamerasHandler(svc.Frigate, hub)
	codes := newCameraCodes(database, hub)
	settingsHandler := &SettingsHandler{db: database, frigate: svc.Frigate, currency: svc.Currency, vikunja: svc.Vikunja, hub: hub, timezone: cfg.Timezone, applyTimezone: svc.ApplyTimezone, applyMQTT: svc.ApplyMQTT}
	camerasHandler.openURL = func() string { return settingsHandler.getSetting("frigate_open_url") }
	aiProvidersHandler := NewAIProvidersHandler(database, svc.AI, cfg)
	gatusSvc := service.NewGatusService(database)
	seerrSvc := service.NewSeerrService(database)
	settingsHandler.checks = serviceChecks{weather: svc.Weather, gatus: gatusSvc, seerr: seerrSvc, vikunja: svc.Vikunja}
	gatusHandler := NewGatusHandler(gatusSvc)
	seerrHandler := NewSeerrHandler(seerrSvc)
	batchHandler := NewBatchHandler(batchSvc, scheduler)
	vikunjaHandler := NewVikunjaHandler(svc.Vikunja)
	choreTemplatesHandler := NewChoreTemplatesHandler(svc.ChoreTemplates, hub)
	tasksHandler := NewTasksHandler(svc.Vikunja, svc.Activity, database, loc, svc.ChoreTemplates, svc.Cash, hub)
	activityHandler := &ActivityHandler{svc: svc.Activity}
	familyBoardHandler := &FamilyBoardHandler{db: database, hub: hub, loc: loc, calendar: svc.Calendar}
	uploadsHandler := NewUploadsHandler(filepath.Dir(cfg.DatabasePath))
	immichHandler := NewImmichHandler(service.NewImmichService(database), hub)
	musicSvc := service.NewMusicService(database)
	musicIntegrationHandler := NewMusicIntegrationHandler(musicSvc)
	oauthHandler := NewOAuthHandler(database, cfg, svc.Vikunja, oauthReg)
	oauthHandler.logins = authHandler.logins // One count per account, whichever way it is tried.
	oauthAdminHandler := NewOAuthAdminHandler(database, oauthReg, familyHandler.logins)
	accountHandler := &AccountHandler{family: familyHandler, registry: oauthReg, logins: familyHandler.logins}
	dashboardHandler := &DashboardHandler{
		db:       database,
		registry: oauthReg,
		cash:     svc.Cash,
		cal:      svc.Calendar,
		chores:   svc.ChoreTemplates,
		weather:  svc.Weather,
		ai:       svc.AI,
		gatus:    gatusSvc,
		seerr:    seerrSvc,
		currency: svc.Currency,
		location: loc,
	}

	// Middleware
	authMw := auth.AuthMiddleware(database, cfg.SessionSecret)

	sessionIsActive := func(r *http.Request) bool {
		user := auth.UserFromContext(r.Context())
		return user != nil && auth.SessionActive(database, user.SessionID)
	}

	// Asked for every message, so a change by an admin applies at once.
	memberMay := func(r *http.Request, permission string) bool {
		user := auth.UserFromContext(r.Context())
		return user != nil && auth.MemberMay(database, user.MemberID, user.Role, permission)
	}

	// Container health check: reachable without a session, and says nothing else.
	r.Get("/healthz", func(w http.ResponseWriter, r *http.Request) {
		if err := database.PingContext(r.Context()); err != nil {
			writeError(w, http.StatusServiceUnavailable, "database unavailable")
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})

	// Session bootstrap and credential exchanges.
	r.Get("/api/setup/status", authHandler.SetupStatus)
	r.Post("/api/setup", authHandler.Setup)
	r.Post("/api/auth/login", authHandler.Login)
	r.Get("/api/auth/oauth/providers", oauthHandler.Providers)
	r.Get("/api/auth/oauth/login", oauthHandler.Login)
	r.Get("/api/auth/oauth/callback", oauthHandler.Callback)
	r.Get("/api/auth/oauth/link", oauthHandler.Pending)
	r.Post("/api/auth/oauth/link", oauthHandler.Link)
	r.Delete("/api/auth/oauth/link", oauthHandler.CancelLink)
	r.Post("/api/invites/accept", inviteHandler.Accept)
	r.Post("/api/kiosks/pending", kioskHandler.StartPending)
	r.Get("/api/kiosks/pending/{token}", kioskHandler.PendingStatus)
	r.Post("/api/kiosks/claim", kioskHandler.Claim)

	// App data is available only to authenticated family and kiosk sessions.

	r.Group(func(r chi.Router) {
		r.Use(authMw, noteWho)
		r.With(announceSettings(hub, "/api/smart/connection")).Route("/api/smart", smartRoutes(database, codes))
		r.With(auth.RequirePermission("dashboard.view")).Route("/api/christmas", christmasRoutes(database, hub))
		// music.view is what puts the Music dock entry on screen, so the routes
		// honour the same switch: hiding music from a session has to hide it
		// from that session's browser too, not just from its sidebar. Writes
		// additionally require music.control inside the handler's own routes,
		// which keeps a read-only session (a kid by default) from starting
		// playback or changing the volume.
		r.With(auth.RequirePermission("music.view")).Route("/api/music", NewMusicHandler(musicSvc, cfg).Routes)

		r.Get("/api/health", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		})
		r.Get("/api/config", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, struct {
				Timezone  string          `json:"timezone"`
				Connected map[string]bool `json:"connected"`
				Version   string          `json:"version"`
				service.Display
			}{cfg.Timezone, connectedServices(database, auth.UserFromContext(r.Context()).FamilyID, svc.Weather.HasLocation()), version.Number(), service.LoadDisplay(database)})
		})

		r.Get("/api/family", familyHandler.List)
		r.Get("/api/family/{id}", familyHandler.Get)

		r.With(auth.RequirePermission("sanders_cash.view")).Get("/api/cash/accounts", cashHandler.ListAccounts)
		r.With(auth.RequirePermission("sanders_cash.view")).Get("/api/cash/accounts/{memberId}", cashHandler.GetAccount)
		r.With(auth.RequirePermission("sanders_cash.view")).Get("/api/cash/transactions/{accountId}", cashHandler.GetTransactions)

		r.With(auth.RequirePermission("sanders_cash.view")).Get("/api/cash/goals", cashHandler.ListGoals)
		r.With(auth.RequirePermission("sanders_cash.view")).Get("/api/cash/insights", cashHandler.Insights)
		r.With(auth.RequirePermission("sanders_cash.view")).Post("/api/cash/goals", cashHandler.CreateGoal)
		r.With(auth.RequirePermission("sanders_cash.view")).Delete("/api/cash/goals/{id}", cashHandler.DeleteGoal)

		r.With(auth.RequirePermission("rewards.view")).Get("/api/rewards", rewardsHandler.ListRewards)
		r.With(auth.RequirePermission("rewards.view")).Get("/api/rewards/redemptions", rewardsHandler.ListRedemptions)

		r.With(auth.RequirePermission("calendar.view")).Get("/api/calendar/sources", calendarHandler.ListSources)
		r.With(auth.RequirePermission("calendar.view")).Get("/api/calendar/events", calendarHandler.GetEvents)

		r.Get("/api/weather", weatherHandler.GetWeather)
		r.With(auth.RequirePermission("settings.edit")).Get("/api/weather/places", weatherHandler.FindPlaces)

		r.Get("/api/ai/status", aiHandler.GetStatus)
		r.Get("/api/ai/briefing", aiHandler.GetDailyBriefing)
		r.Get("/api/ai/weather-insight", aiHandler.GetWeatherInsight)

		r.Get("/api/gatus/status", gatusHandler.GetStatus)
		r.Get("/api/seerr/requests", seerrHandler.GetRequests)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/seerr/requests/{id}/approve", seerrHandler.Approve)
		r.With(auth.RequirePermission("tasks.view")).Get("/api/vikunja/tasks", vikunjaHandler.GetTasks)
		r.With(auth.RequirePermission("tasks.view")).Get("/api/vikunja/projects", vikunjaHandler.GetProjects)

		r.With(auth.RequirePermission("chores.view")).Get("/api/chore-templates", choreTemplatesHandler.List)
		r.Get("/api/activity", activityHandler.List)

		r.Get("/api/currency-name", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]string{"name": svc.Currency.GetCurrencyName()})
		})

		r.Get("/api/immich/album", immichHandler.GetAlbum)
		r.Get("/api/immich/assets/{id}", immichHandler.ProxyAsset)
		r.Get("/api/immich/assets/{id}/motion", immichHandler.ProxyMotion)

		r.Get("/api/uploads/{filename}", uploadsHandler.Serve)

		r.Get("/api/settings", settingsHandler.Get)
		r.Get("/api/dashboard", dashboardHandler.Get)

		r.Get("/ws", func(w http.ResponseWriter, r *http.Request) {
			ServeWS(hub, w, r, sessionIsActive, memberMay)
		})

		r.Get("/api/auth/me", authHandler.Me)
		r.Post("/api/auth/logout", authHandler.Logout)

		// Private family board. Reads and writes require a valid family or
		// paired-kiosk session; handlers additionally scope every row by family.
		r.With(auth.RequirePermission("notes.view")).Get("/api/notes", familyBoardHandler.ListNotes)
		r.With(auth.RequirePermission("notes.edit")).Post("/api/notes", familyBoardHandler.CreateNote)
		r.With(auth.RequirePermission("notes.edit")).Put("/api/notes/{id}", familyBoardHandler.UpdateNote)
		r.With(auth.RequirePermission("notes.edit")).Delete("/api/notes/{id}", familyBoardHandler.DeleteNote)
		r.With(auth.RequirePermission("family.manage")).Get("/api/friends-and-family", familyBoardHandler.ListCountdownPeople)
		r.With(auth.RequirePermission("family.manage")).Post("/api/friends-and-family", familyBoardHandler.SaveCountdownPerson)
		r.With(auth.RequirePermission("family.manage")).Put("/api/friends-and-family/{id}", familyBoardHandler.SaveCountdownPerson)
		r.With(auth.RequirePermission("family.manage")).Delete("/api/friends-and-family/{id}", familyBoardHandler.DeleteCountdownPerson)
		r.With(auth.RequirePermission("countdowns.view")).Get("/api/countdowns", familyBoardHandler.ListCountdowns)
		r.With(auth.RequirePermission("countdowns.manage")).Post("/api/countdowns", familyBoardHandler.CreateCountdown)
		r.With(auth.RequirePermission("countdowns.manage")).Put("/api/countdowns/{id}", familyBoardHandler.UpdateCountdown)
		r.With(auth.RequirePermission("countdowns.manage")).Delete("/api/countdowns/{id}", familyBoardHandler.DeleteCountdown)
		r.With(auth.RequirePermission("countdowns.manage")).Put("/api/countdowns/preferences/holidays", familyBoardHandler.UpdateHolidayPreferences)
		r.With(auth.RequirePermission("countdowns.manage")).Put("/api/countdowns/preferences/holidays/{holidayId}/photo", familyBoardHandler.UpdateHolidayPhoto)
		r.With(auth.RequirePermission("countdowns.view")).Get("/api/timers", familyBoardHandler.ListTimers)
		r.With(auth.RequirePermission("countdowns.manage")).Post("/api/timers", familyBoardHandler.CreateTimer)
		r.With(auth.RequirePermission("countdowns.manage")).Put("/api/timers/{id}", familyBoardHandler.UpdateTimer)
		r.With(auth.RequirePermission("countdowns.manage")).Delete("/api/timers/{id}", familyBoardHandler.DeleteTimer)

		// Kiosk pairing (adults approve a device)
		r.With(auth.RequirePermission("family.manage")).Get("/api/kiosks", kioskHandler.List)
		r.With(auth.RequirePermission("family.manage")).Post("/api/kiosks", kioskHandler.Create)
		r.With(auth.RequirePermission("family.manage")).Post("/api/kiosks/{id}/pairing", kioskHandler.CreatePairing)
		r.With(auth.RequirePermission("family.manage")).Post("/api/kiosks/{id}/logout", kioskHandler.Logout)
		r.With(auth.RequirePermission("family.manage")).Delete("/api/kiosks/{id}", kioskHandler.Delete)
		r.With(auth.RequirePermission("family.manage")).Post("/api/kiosks/approve", kioskHandler.Approve)

		// Camera reads (kiosk sessions are valid sessions, so paired kiosks
		// keep access; anonymous visitors do not)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras", camerasHandler.ListCameras)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/frigate/open", camerasHandler.OpenFrigate)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/status", camerasHandler.GetStatus)
		r.With(auth.RequirePermission("cameras.view"), codes.guard).Get("/api/cameras/{name}/snapshot", camerasHandler.GetSnapshot)
		r.With(auth.RequirePermission("cameras.view"), codes.guard).Get("/api/cameras/{name}/stream", StreamProxy(svc.Frigate, func(r *http.Request) bool {
			return sessionIsActive(r) && codes.watching(r)
		}))
		r.Get("/api/cameras/codes", codes.List)
		r.Post("/api/cameras/{name}/open", codes.Open)
		r.Post("/api/cameras/{name}/close", codes.Close)
		r.With(auth.RequirePermission("settings.edit")).Put("/api/cameras/{name}/code", codes.Set)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/events", camerasHandler.ListEvents)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/events/{eventId}/thumbnail", camerasHandler.GetEventThumbnail)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/events/{eventId}/snapshot", camerasHandler.GetEventSnapshot)
		r.With(auth.RequirePermission("cameras.view")).Get("/api/cameras/events/{eventId}/clip", camerasHandler.GetEventClip)

		// Family management
		r.With(auth.RequirePermission("family.manage")).Post("/api/family", familyHandler.Create)
		r.With(auth.RequirePermission("family.manage")).Put("/api/family/{id}", familyHandler.Update)
		r.With(auth.RequirePermission("family.manage")).Put("/api/family/{id}/participation", familyHandler.UpdateParticipation)
		r.With(auth.RequirePermission("family.manage")).Get("/api/family/{id}/permissions", familyHandler.GetPermissions)
		r.With(auth.RequirePermission("family.manage")).Put("/api/family/{id}/permissions", familyHandler.SetPermission)
		r.With(auth.RequirePermission("family.manage")).Delete("/api/family/{id}", familyHandler.Delete)

		// Cash writes
		r.With(auth.RequirePermission("sanders_cash.award")).Post("/api/cash/transactions", cashHandler.CreateTransaction)
		r.With(auth.RequirePermission("sanders_cash.award")).Put("/api/cash/transactions/{id}", cashHandler.UpdateTransaction)
		r.With(auth.RequirePermission("sanders_cash.award")).Delete("/api/cash/transactions/{id}", cashHandler.DeleteTransaction)
		r.With(auth.RequirePermission("sanders_cash.award")).Post("/api/cash/quick-award/{memberId}", cashHandler.QuickAward)

		// Rewards writes
		r.With(auth.RequirePermission("rewards.manage")).Post("/api/rewards", rewardsHandler.CreateReward)
		r.With(auth.RequirePermission("rewards.manage")).Put("/api/rewards/{id}", rewardsHandler.UpdateReward)
		r.With(auth.RequirePermission("rewards.manage")).Delete("/api/rewards/{id}", rewardsHandler.DeleteReward)
		r.With(auth.RequirePermission("rewards.redeem")).Post("/api/rewards/redeem", rewardsHandler.RequestRedemption)
		r.With(auth.RequirePermission("rewards.redeem")).Delete("/api/rewards/redemptions/{id}", rewardsHandler.WithdrawRedemption)
		r.With(auth.RequirePermission("rewards.resolve")).Put("/api/rewards/redemptions/{id}", rewardsHandler.ResolveRedemption)

		// Calendar writes
		r.With(auth.RequirePermission("calendar.edit")).Get("/api/calendar/sources/{id}/remote-calendars", calendarHandler.ListRemoteCalendars)
		r.With(auth.RequirePermission("calendar.edit")).Post("/api/calendar/sources", calendarHandler.CreateSource)
		r.With(auth.RequirePermission("calendar.edit")).Post("/api/calendar/sources/{id}/sync", calendarHandler.SyncSource)
		r.With(auth.RequirePermission("calendar.edit")).Put("/api/calendar/sources/{id}", calendarHandler.UpdateSource)
		r.With(auth.RequirePermission("calendar.edit")).Delete("/api/calendar/sources/{id}", calendarHandler.DeleteSource)
		r.With(auth.RequirePermission("calendar.edit")).Post("/api/calendar/events", calendarHandler.CreateEvent)
		r.With(auth.RequirePermission("calendar.edit")).Put("/api/calendar/events/{id}", calendarHandler.UpdateEvent)
		r.With(auth.RequirePermission("calendar.edit")).Put("/api/calendar/events/{id}/{repeat}", calendarHandler.UpdateEvent)
		r.With(auth.RequirePermission("calendar.edit")).Delete("/api/calendar/events/{id}", calendarHandler.DeleteEvent)
		r.With(auth.RequirePermission("calendar.edit")).Delete("/api/calendar/events/{id}/{repeat}", calendarHandler.DeleteEvent)
		r.With(auth.RequirePermission("calendar.edit")).Post("/api/calendar/sync", calendarHandler.SyncNow)

		// Chore templates
		r.With(auth.RequirePermission("chores.manage")).Get("/api/chore-templates/history", choreTemplatesHandler.History)
		r.With(auth.RequirePermission("chores.manage")).Post("/api/chore-templates", choreTemplatesHandler.Create)
		r.With(auth.RequirePermission("chores.manage")).Put("/api/chore-templates/{id}", choreTemplatesHandler.Update)
		r.With(auth.RequirePermission("chores.manage")).Delete("/api/chore-templates/{id}", choreTemplatesHandler.Delete)

		// Tasks (adult task management)
		r.With(auth.RequirePermission("tasks.view")).Get("/api/tasks", tasksHandler.ListMyTasks)
		r.With(auth.RequirePermission("tasks.manage")).Post("/api/tasks", tasksHandler.Create)
		r.With(auth.RequirePermission("tasks.manage")).Put("/api/tasks/{taskId}", tasksHandler.Update)
		r.With(auth.RequirePermission("tasks.manage")).Delete("/api/tasks/{taskId}", tasksHandler.Delete)
		r.Post("/api/tasks/{taskId}/complete", tasksHandler.Complete)
		r.Post("/api/tasks/{taskId}/uncomplete", tasksHandler.Uncomplete)

		// Settings
		r.With(auth.RequirePermission("settings.edit")).Put("/api/settings", settingsHandler.Update)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/settings/mqtt/test", settingsHandler.TestMQTT)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/settings/{service}/test", settingsHandler.Test)

		// AI providers
		r.With(auth.RequirePermission("settings.edit")).Get("/api/ai/providers", aiProvidersHandler.List)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/ai/providers", aiProvidersHandler.Create)
		r.With(auth.RequirePermission("settings.edit")).Put("/api/ai/providers/{id}", aiProvidersHandler.Update)
		r.With(auth.RequirePermission("settings.edit")).Delete("/api/ai/providers/{id}", aiProvidersHandler.Delete)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/ai/providers/test", aiProvidersHandler.TestConnection)
		r.With(auth.RequirePermission("settings.edit")).Get("/api/ai/providers/{id}/models", aiProvidersHandler.ListModels)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/ai/briefing", aiHandler.RegenerateDailyBriefing)

		// Batch
		r.With(auth.RequirePermission("settings.view")).Get("/api/batch/runs", batchHandler.ListRuns)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/batch/trigger/briefing", batchHandler.TriggerBriefing)

		// Uploads
		r.Post("/api/uploads", uploadsHandler.Upload)

		// Immich album sources (multi-album / multi-account screensaver)
		r.With(auth.RequirePermission("settings.edit")).Get("/api/immich/sources", immichHandler.ListSources)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/immich/sources", immichHandler.CreateSource)
		r.With(auth.RequirePermission("settings.edit")).Put("/api/immich/sources/{id}", immichHandler.UpdateSource)
		r.With(auth.RequirePermission("settings.edit")).Delete("/api/immich/sources/{id}", immichHandler.DeleteSource)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/immich/sources/test", immichHandler.TestConfig)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/immich/sources/{id}/test", immichHandler.TestSource)

		// Screensaver photo reports: any signed-in session (kids and kiosks
		// included) may report the photo on screen; reviewing the reports
		// needs settings.edit, like the other Immich settings routes.
		r.Post("/api/immich/reports", immichHandler.ReportPhoto)
		r.With(auth.RequirePermission("settings.edit")).Get("/api/immich/reports", immichHandler.ListReports)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/immich/reports/{id}/ignore", immichHandler.IgnoreReport)
		r.With(auth.RequirePermission("settings.edit")).Post("/api/immich/reports/{id}/remove", immichHandler.RemoveReport)

		// Music Assistant integration (Settings > Integrations > Music): per-family
		// servers and the speaker allowlist. Registered on the same /api/music
		// prefix as the playback routes but behind settings.edit; the sub-paths
		// (/servers...) never collide with the playback paths (library, now-playing,
		// play, control), so they are listed as full paths rather than a second
		// Mount on /api/music, which chi rejects.
		musicSettings := auth.RequirePermission("settings.edit")
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Get("/api/music/servers", musicIntegrationHandler.ListServers)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Post("/api/music/servers", musicIntegrationHandler.CreateServer)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Put("/api/music/servers/{id}", musicIntegrationHandler.UpdateServer)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Delete("/api/music/servers/{id}", musicIntegrationHandler.DeleteServer)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Post("/api/music/servers/test", musicIntegrationHandler.TestConfig)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Post("/api/music/servers/{id}/test", musicIntegrationHandler.TestServer)
		r.With(musicSettings, announceSettings(hub, "/api/music/servers")).Post("/api/music/servers/{id}/players", musicIntegrationHandler.SetPlayers)

		// Whoever controls a sign-in provider can sign in as anyone.
		r.With(auth.RequireAdmin).Get("/api/admin/oauth-providers", oauthAdminHandler.List)
		r.With(auth.RequireAdmin).Post("/api/admin/oauth-providers", oauthAdminHandler.Create)
		r.With(auth.RequireAdmin).Put("/api/admin/oauth-providers/{id}", oauthAdminHandler.Update)
		r.With(auth.RequireAdmin).Delete("/api/admin/oauth-providers/{id}", oauthAdminHandler.Delete)

		r.With(auth.RequireAdmin).Post("/api/admin/oauth-providers/test", oauthAdminHandler.TestUnsaved)
		r.With(auth.RequireAdmin).Post("/api/admin/oauth-providers/{id}/test", oauthAdminHandler.Test)
		r.With(auth.RequireAdmin).Get("/api/admin/sign-in", oauthAdminHandler.SignIn)
		r.With(auth.RequireAdmin).Get("/api/admin/users", familyHandler.ListUsers)
		r.With(auth.RequireAdmin).Post("/api/admin/users/{id}/disconnect", familyHandler.DisconnectSingleSignOn)
		r.With(auth.RequireAdmin).Get("/api/admin/logs", listLogs)

		// Someone's own account. Kids do not get here: a parent looks after theirs.
		r.With(auth.RequirePermission("settings.view")).Get("/api/account", accountHandler.Get)
		r.With(auth.RequirePermission("settings.view")).Get("/api/account/export", accountHandler.Export)
		r.With(auth.RequirePermission("settings.view")).Post("/api/account/sign-out-others", accountHandler.SignOutOthers)
		r.With(auth.RequirePermission("settings.view")).Post("/api/account/connect", oauthHandler.Connect)
		r.With(auth.RequirePermission("settings.view")).Post("/api/account/disconnect", accountHandler.Disconnect)
		r.With(auth.RequirePermission("settings.view")).Post("/api/account/delete", accountHandler.Delete)

		// Invites
		r.With(auth.RequirePermission("invites.manage")).Post("/api/invites", inviteHandler.Create)
		r.With(auth.RequirePermission("invites.manage")).Get("/api/invites", inviteHandler.List)
		r.With(auth.RequirePermission("invites.manage")).Delete("/api/invites/{id}", inviteHandler.Revoke)
	})

	// SPA handler
	if staticDir := cfg.StaticDir; staticDir != "" {
		r.NotFound(spaHandler(staticDir))
	}

	return r
}

func spaHandler(staticDir string) http.HandlerFunc {
	fileServer := http.FileServer(http.Dir(staticDir))
	return func(w http.ResponseWriter, r *http.Request) {
		path := filepath.Clean(r.URL.Path)
		if strings.HasPrefix(path, "/api/") || path == "/ws" {
			http.NotFound(w, r)
			return
		}
		rel := strings.TrimPrefix(path, "/")
		if rel == "" || rel == "index.html" {
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
			return
		}
		if _, err := fs.Stat(os.DirFS(staticDir), rel); err != nil {
			w.Header().Set("Cache-Control", "no-cache")
			if strings.HasPrefix(path, "/assets/") {
				http.NotFound(w, r)
				return
			}
			http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
			return
		}
		if strings.HasPrefix(path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		fileServer.ServeHTTP(w, r)
	}
}
