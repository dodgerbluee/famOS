package main

import (
	"cmp"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/frigate"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/version"
)

func main() {
	logs.Start()
	cfg := config.Load()
	if len(os.Args) > 1 {
		if err := runCommand(cfg, os.Args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err := cfg.Check(); err != nil {
		fatal("could not start", err)
	}
	if err := cfg.EnsureSessionSecret(); err != nil {
		fatal("could not read or make the session secret", err)
	}

	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		fatal("failed to open database", err)
	}
	defer database.Close()

	if err := database.Migrate(); err != nil {
		fatal("failed to run migrations", err)
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	app := newApp(ctx, database, cfg)
	defer app.stopAlerts()

	srv := &http.Server{
		Addr:         fmt.Sprintf(":%d", cfg.Port),
		Handler:      app,
		ReadTimeout:  15 * time.Second,
		WriteTimeout: 60 * time.Second,
		IdleTimeout:  60 * time.Second,
	}

	go func() {
		slog.Info("Horizon is listening", "port", cfg.Port, "version", version.Number())
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			fatal("server error", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	logs.Infof("shutting down server...")
	cancel()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		fatal("server forced shutdown", err)
	}
	logs.Infof("server stopped")
}

func fatal(problem string, err error) {
	slog.Error(problem, "problem", err)
	os.Exit(1)
}

func getSetting(database *db.DB, key string) string {
	var raw string
	err := database.QueryRow("SELECT value FROM app_settings WHERE key = ?", key).Scan(database.Secret(&raw))
	if err != nil {
		return ""
	}
	var s string
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		return raw
	}
	return s
}

func applyFrigateSettings(database *db.DB, client *frigate.Client) {
	url := getSetting(database, "frigate_url")
	user := getSetting(database, "frigate_username")
	pass := getSetting(database, "frigate_password")

	client.Configure(url, user, pass, getSetting(database, "frigate_proxy_secret"))
	if url != "" {
		logs.Infof("Frigate configured: %s (auth: %v)", url, user != "")
	}
}

func getMQTTConfig(database *db.DB) *frigate.MQTTConfig {
	host := getSetting(database, "mqtt_host")
	if host == "" {
		return nil
	}
	port, err := strconv.Atoi(getSetting(database, "mqtt_port"))
	if err != nil || port <= 0 {
		port = 1883
	}
	return &frigate.MQTTConfig{
		Host:      host,
		Port:      port,
		Username:  getSetting(database, "mqtt_username"),
		Password:  getSetting(database, "mqtt_password"),
		ClientID:  cmp.Or(getSetting(database, "mqtt_client_id"), "famos"),
		BaseTopic: cmp.Or(getSetting(database, "mqtt_base_topic"), "frigate"),
	}
}

func shouldBroadcastMotionAlert(database *db.DB, alert frigate.MotionAlert) bool {
	labels := splitSettingList(getSetting(database, "motion_alert_labels"))
	if len(labels) > 0 && !containsIgnoreCase(labels, alert.Label) {
		return false
	}

	cameras := splitSettingList(getSetting(database, "motion_alert_cameras"))
	if len(cameras) > 0 && !containsIgnoreCase(cameras, alert.Camera) {
		return false
	}

	return true
}

func splitSettingList(raw string) []string {
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	items := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed != "" {
			items = append(items, trimmed)
		}
	}
	return items
}

func containsIgnoreCase(values []string, target string) bool {
	for _, value := range values {
		if strings.EqualFold(value, target) {
			return true
		}
	}
	return false
}
