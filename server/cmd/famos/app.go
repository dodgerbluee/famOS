package main

import (
	"context"
	"net/http"
	"sync"
	"sync/atomic"

	"github.com/dodgerbluee/famOS/server/internal/api"
	"github.com/dodgerbluee/famOS/server/internal/background"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

// app is the part of the server that depends on the household's timezone. It
// can start again with another one while the port and the open screens stay.
type app struct {
	ctx     context.Context
	db      *db.DB
	cfg     *config.Config
	hub     *api.Hub
	batch   *service.BatchService
	handler atomic.Pointer[http.Handler]

	mu       sync.Mutex
	timezone string
	stop     context.CancelFunc

	alertsMu    sync.Mutex
	alertConfig frigate.MQTTConfig
	alerts      *frigate.MQTTSubscriber
}

func newApp(ctx context.Context, database *db.DB, cfg *config.Config) *app {
	a := &app{ctx: ctx, db: database, cfg: cfg, hub: api.NewHub(), batch: service.NewBatchService(database)}
	go a.hub.Run()
	a.start()
	a.connectAlerts()
	return a
}

func (a *app) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	(*a.handler.Load()).ServeHTTP(w, r)
}

// start does nothing when the timezone is the one in use. Requests that are
// being answered finish on the parts they began with.
func (a *app) start() {
	a.mu.Lock()
	defer a.mu.Unlock()
	timezone := service.Timezone(a.db, a.cfg.Timezone)
	if timezone == a.timezone {
		return
	}
	if a.stop != nil {
		logs.Infof("the timezone is now %s", timezone)
		a.stop()
	}
	cfg := *a.cfg
	cfg.Timezone = timezone

	svc := api.NewServices(a.db, &cfg)
	svc.ApplyTimezone = a.start
	svc.ApplyMQTT = a.connectAlerts
	applyFrigateSettings(a.db, svc.Frigate)
	poller := service.NewChorePollerService(a.db, svc.Vikunja, svc.Cash)
	scheduler := background.NewScheduler(svc.Calendar, svc.Weather, svc.Cash, svc.AI, a.batch, poller, svc.ChoreTemplates, svc.Activity, a.db, a.hub.Broadcast, timezone)
	router := api.NewRouter(a.db, &cfg, svc, a.hub, a.batch, scheduler)
	a.handler.Store(&router)

	ctx, stop := context.WithCancel(a.ctx)
	scheduler.Start(ctx)
	go api.WatchFlights(ctx, a.db)
	a.timezone, a.stop = timezone, stop
}

// connectAlerts listens for motion alerts at the broker in the settings. It
// leaves a connection alone when nothing about it changed.
func (a *app) connectAlerts() {
	a.alertsMu.Lock()
	defer a.alertsMu.Unlock()
	var wanted frigate.MQTTConfig
	if config := getMQTTConfig(a.db); config != nil {
		wanted = *config
	}
	if wanted == a.alertConfig {
		return
	}
	if a.alerts != nil {
		a.alerts.Stop()
		a.alerts = nil
	}
	a.alertConfig = wanted
	if wanted.Host == "" {
		return
	}
	a.alerts = frigate.NewMQTTSubscriber(wanted, func(alert frigate.MotionAlert) {
		if !shouldBroadcastMotionAlert(a.db, alert) {
			return
		}
		logs.Infof("motion alert: %s detected on %s", alert.Label, alert.Camera)
		a.hub.Broadcast("motion_alert", alert)
	})
	a.alerts.Start()
}

func (a *app) stopAlerts() {
	a.alertsMu.Lock()
	defer a.alertsMu.Unlock()
	if a.alerts != nil {
		a.alerts.Stop()
	}
}
