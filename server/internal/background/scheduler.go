package background

import (
	"context"
	"encoding/json"
	"log"
	"time"

	"github.com/sandershome/server/internal/ai"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
	"github.com/sandershome/server/internal/service"
)

type BroadcastFunc func(msgType string, payload any)

type Scheduler struct {
	calendar    *service.CalendarService
	weather     *service.WeatherService
	cash        *service.SandersCashService
	engine      *ai.Engine
	batch       *service.BatchService
	chorePoller *service.ChorePollerService
	chores      *service.ChoreTemplateService
	activity    *service.ActivityService
	db          *db.DB
	broadcast   BroadcastFunc
	timezone    string
}

func NewScheduler(
	calendar *service.CalendarService,
	weather *service.WeatherService,
	cash *service.SandersCashService,
	engine *ai.Engine,
	batch *service.BatchService,
	chorePoller *service.ChorePollerService,
	chores *service.ChoreTemplateService,
	activity *service.ActivityService,
	database *db.DB,
	broadcast BroadcastFunc,
	timezone string,
) *Scheduler {
	return &Scheduler{
		calendar:    calendar,
		weather:     weather,
		cash:        cash,
		engine:      engine,
		batch:       batch,
		chorePoller: chorePoller,
		chores:      chores,
		activity:    activity,
		db:          database,
		broadcast:   broadcast,
		timezone:    timezone,
	}
}

func (s *Scheduler) Start(ctx context.Context) {
	go s.runCalendarSync(ctx)
	go s.runDailyBriefing(ctx)
	go s.runSessionCleanup(ctx)
	go s.runWeatherRefresh(ctx)
	if s.chorePoller != nil {
		go s.runChorePoller(ctx)
	}
}

// runWeatherRefresh keeps the weather cache warm on a fixed cadence so page
// loads never trigger open-meteo calls (which was tripping their rate limit).
func (s *Scheduler) runWeatherRefresh(ctx context.Context) {
	if err := s.weather.Refresh(ctx); err != nil {
		log.Printf("initial weather refresh failed: %v", err)
	}

	ticker := time.NewTicker(15 * time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := s.weather.Refresh(ctx); err != nil {
				log.Printf("weather refresh failed: %v", err)
			}
		}
	}
}

func (s *Scheduler) runSessionCleanup(ctx context.Context) {
	ticker := time.NewTicker(1 * time.Hour)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			auth.CleanExpiredSessions(s.db)
		}
	}
}

func (s *Scheduler) runCalendarSync(ctx context.Context) {
	results := s.calendar.SyncAllSources(ctx)
	s.broadcast("calendar_synced", map[string]any{"status": "complete", "results": results})

	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			log.Println("running scheduled calendar sync...")
			results := s.calendar.SyncAllSources(ctx)
			s.broadcast("calendar_synced", map[string]any{"status": "complete", "results": results})
		}
	}
}

func (s *Scheduler) reconcileChores(ctx context.Context) {
	if s.chores == nil {
		return
	}
	changed, err := s.chores.ReconcileSchedules(ctx)
	if err != nil {
		log.Printf("chore schedule reconciliation: %v", err)
	}
	if changed {
		s.broadcast("chore_templates_updated", nil)
	}
}

func (s *Scheduler) runChorePoller(ctx context.Context) {
	s.reconcileChores(ctx)
	if err := s.chorePoller.Poll(ctx); err != nil {
		log.Printf("initial chore poller error: %v", err)
	}
	if s.activity != nil {
		if err := s.activity.SnapshotAll(ctx); err != nil {
			log.Printf("initial activity snapshot error: %v", err)
		}
	}
	ticker := time.NewTicker(2 * time.Minute)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.reconcileChores(ctx)
			if err := s.chorePoller.Poll(ctx); err != nil {
				log.Printf("chore poller error: %v", err)
			}
			if s.activity != nil {
				if err := s.activity.SnapshotAll(ctx); err != nil {
					log.Printf("activity snapshot error: %v", err)
				}
			}
		}
	}
}

// runDailyBriefing keeps a briefing cached for the current part of day. The
// briefing cache key includes the part of day (morning/afternoon/evening/
// night), so an hourly check picks up each rollover and generates in the
// background — page loads then only ever read from cache.
func (s *Scheduler) runDailyBriefing(ctx context.Context) {
	s.ensureBriefing(ctx)

	ticker := time.NewTicker(1 * time.Hour)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			s.ensureBriefing(ctx)
		}
	}
}

func (s *Scheduler) ensureBriefing(ctx context.Context) {
	if s.engine.CachedBriefing() != nil {
		return
	}
	s.generateBriefing(ctx)
}

func (s *Scheduler) GenerateBriefingNow(ctx context.Context) {
	s.generateBriefing(ctx)
}

func (s *Scheduler) generateBriefing(ctx context.Context) {
	runID := s.batch.StartRun("daily_briefing")
	log.Println("generating daily AI briefing...")

	loc, err := time.LoadLocation(s.timezone)
	if err != nil {
		loc = time.UTC
	}
	today := time.Now().In(loc)
	start := time.Date(today.Year(), today.Month(), today.Day(), 0, 0, 0, 0, loc)
	end := start.Add(24 * time.Hour)

	events, _ := s.calendar.GetEvents(start, end)
	eventsJSON, _ := json.Marshal(events)

	weatherData, _ := s.weather.GetWeather(ctx)
	weatherJSON, _ := json.Marshal(weatherData)

	accounts, _ := s.cash.ListAccounts()
	cashJSON, _ := json.Marshal(accounts)

	briefing, err := s.engine.GenerateDailyBriefing(ctx, string(eventsJSON), string(weatherJSON), string(cashJSON), true)
	if err != nil {
		log.Printf("daily briefing generation failed: %v", err)
		s.batch.FailRun(runID, err.Error())
		s.broadcast("batch_run_complete", map[string]string{"job": "daily_briefing", "status": "error"})
		return
	}

	result, _ := json.Marshal(briefing)
	s.batch.CompleteRun(runID, string(result))
	s.broadcast("batch_run_complete", map[string]string{"job": "daily_briefing", "status": "success"})
	log.Println("daily briefing generated successfully")
}
