package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/sandershome/server/internal/config"
	"github.com/sandershome/server/internal/db"
	"github.com/sandershome/server/internal/frigate"
)

func main() {
	cfg := config.Load()
	if len(os.Args) > 1 {
		if err := runCommand(cfg, os.Args[1:]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if err := cfg.EnsureSessionSecret(); err != nil {
		log.Fatal(err)
	}

	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		log.Fatalf("failed to open database: %v", err)
	}
	defer database.Close()

	if err := database.Migrate(); err != nil {
		log.Fatalf("failed to run migrations: %v", err)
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
		log.Printf("Horizon listening on :%d", cfg.Port)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("server error: %v", err)
		}
	}()

	quit := make(chan os.Signal, 1)
	signal.Notify(quit, syscall.SIGINT, syscall.SIGTERM)
	<-quit

	log.Println("shutting down server...")
	cancel()
	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Fatalf("server forced shutdown: %v", err)
	}
	log.Println("server stopped")
}

// runCommand handles "sandershome backup [file]", which is safe while the
// server is running.
func runCommand(cfg *config.Config, args []string) error {
	if args[0] != "backup" || len(args) > 2 {
		return fmt.Errorf("usage: sandershome [backup [file]]")
	}
	path := filepath.Join(filepath.Dir(cfg.DatabasePath), "backups", time.Now().Format("sandershome-20060102-150405.db"))
	if len(args) == 2 {
		path = args[1]
	}
	if _, err := os.Stat(cfg.DatabasePath); err != nil {
		return fmt.Errorf("no database to back up: %w", err)
	}
	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		return err
	}
	defer database.Close()
	if err := database.Backup(path); err != nil {
		return fmt.Errorf("backup failed: %w", err)
	}
	fmt.Println(path)
	return nil
}

func getSetting(database *db.DB, key string) string {
	var raw string
	err := database.QueryRow("SELECT value FROM app_settings WHERE key = ?", key).Scan(&raw)
	if err != nil {
		return ""
	}
	var s string
	if err := json.Unmarshal([]byte(raw), &s); err != nil {
		return raw
	}
	return s
}

func applyFrigateSettings(database *db.DB, client *frigate.Client, cfg *config.Config) {
	url := getSetting(database, "frigate_url")
	user := getSetting(database, "frigate_username")
	pass := getSetting(database, "frigate_password")

	if url == "" {
		url = cfg.FrigateURL
	}
	client.Configure(url, user, pass)
	if url != "" {
		log.Printf("Frigate configured: %s (auth: %v)", url, user != "")
	}
}

func getMQTTConfig(database *db.DB, cfg *config.Config) *frigate.MQTTConfig {
	host := getSetting(database, "mqtt_host")
	if host == "" {
		legacyBroker := getSetting(database, "mqtt_broker")
		if legacyBroker != "" {
			host, _ = config.ParseLegacyMQTTBroker(legacyBroker)
		}
	}
	if host == "" {
		host = cfg.MQTTHost
	}
	if host == "" {
		return nil
	}

	port := cfg.MQTTPort
	if rawPort := getSetting(database, "mqtt_port"); rawPort != "" {
		if parsed, err := strconv.Atoi(rawPort); err == nil && parsed > 0 {
			port = parsed
		}
	} else if legacyBroker := getSetting(database, "mqtt_broker"); legacyBroker != "" {
		_, parsedPort := config.ParseLegacyMQTTBroker(legacyBroker)
		port = parsedPort
	}

	baseTopic := getSetting(database, "mqtt_base_topic")
	if baseTopic == "" {
		baseTopic = cfg.MQTTBaseTopic
	}
	clientID := getSetting(database, "mqtt_client_id")
	if clientID == "" {
		clientID = cfg.MQTTClientID
	}

	return &frigate.MQTTConfig{
		Host:      host,
		Port:      port,
		Username:  firstNonEmpty(getSetting(database, "mqtt_username"), cfg.MQTTUsername),
		Password:  firstNonEmpty(getSetting(database, "mqtt_password"), cfg.MQTTPassword),
		ClientID:  clientID,
		BaseTopic: baseTopic,
	}
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if value != "" {
			return value
		}
	}
	return ""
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
