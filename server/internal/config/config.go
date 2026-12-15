package config

import (
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Port          int
	DatabasePath  string
	SessionSecret string

	// AI
	AIProvider  string
	OllamaURL   string
	OllamaModel string

	// Frigate
	FrigateURL          string
	MQTTBroker          string
	MQTTHost            string
	MQTTPort            int
	MQTTUsername        string
	MQTTPassword        string
	MQTTDiscoveryPrefix string
	MQTTBaseTopic       string
	MQTTClientID        string

	// Home Assistant
	HAURL   string
	HAToken string

	// Music Assistant
	MusicAssistantURL             string
	MusicAssistantToken           string
	MusicAssistantFamilyID        string
	MusicAssistantKioskID         string
	MusicAssistantPlayerID        string
	MusicAssistantAllowedPlayers  []string
	// MusicAssistantAllowDevOrigins additionally trusts the local Vite/dev
	// frontends for browser-originated Music Assistant calls. Production
	// deployments keep it false so only FrontendURL and same-origin requests
	// are accepted.
	MusicAssistantAllowDevOrigins bool

	// Weather
	LocationLat float64
	LocationLon float64

	// Frontend
	FrontendURL string
	StaticDir   string
	Timezone    string

	// OIDC (env fallback; DB providers take precedence)
	OAuthProvider        string
	OAuthClientID        string
	OAuthClientSecret    string
	OAuthIssuerURL       string
	OAuthScopes          string
	OAuthDisplayName     string
	OAuthAutoRegister    bool
	OAuthAllowLocalLogin bool
}

func Load() *Config {
	legacyBroker := envStr("MQTT_BROKER", "tcp://localhost:1883")
	mqttHost, mqttPort := ParseLegacyMQTTBroker(legacyBroker)
	timezone := envTimezone("TZ", "UTC")

	return &Config{
		Port:          envInt("PORT", 8080),
		DatabasePath:  envStr("DATABASE_PATH", "./data/sandershome.db"),
		SessionSecret: envStr("SESSION_SECRET", "change-me-in-production"),

		AIProvider:  envStr("AI_PROVIDER", "ollama"),
		OllamaURL:   envStr("OLLAMA_URL", "http://localhost:11434"),
		OllamaModel: envStr("OLLAMA_MODEL", "llama3.1"),

		FrigateURL:          envStr("FRIGATE_URL", "http://localhost:5000"),
		MQTTBroker:          legacyBroker,
		MQTTHost:            envStr("MQTT_HOST", mqttHost),
		MQTTPort:            envInt("MQTT_PORT", mqttPort),
		MQTTUsername:        envStr("MQTT_USERNAME", ""),
		MQTTPassword:        envStr("MQTT_PASSWORD", ""),
		MQTTDiscoveryPrefix: envStr("MQTT_DISCOVERY_PREFIX", "homeassistant"),
		MQTTBaseTopic:       envStr("MQTT_BASE_TOPIC", "frigate"),
		MQTTClientID:        envStr("MQTT_CLIENT_ID", "sandershome"),

		HAURL:   envStr("HA_URL", "http://localhost:8123"),
		HAToken: envStr("HA_TOKEN", ""),

		MusicAssistantURL:             envStr("MUSIC_ASSISTANT_URL", "http://localhost:8095"),
		MusicAssistantToken:           envStr("MUSIC_ASSISTANT_TOKEN", ""),
		MusicAssistantFamilyID:        envStr("MUSIC_ASSISTANT_FAMILY_ID", ""),
		MusicAssistantKioskID:         envStr("MUSIC_ASSISTANT_KIOSK_ID", ""),
		MusicAssistantPlayerID:        envStr("MUSIC_ASSISTANT_PLAYER_ID", ""),
		MusicAssistantAllowedPlayers:  envList("MUSIC_ASSISTANT_ALLOWED_PLAYERS"),
		MusicAssistantAllowDevOrigins: envBool("MUSIC_ASSISTANT_ALLOW_DEV_ORIGINS", false),

		LocationLat: envFloat("LOCATION_LAT", 0),
		LocationLon: envFloat("LOCATION_LON", 0),

		FrontendURL: envStr("FRONTEND_URL", "http://localhost:5173"),
		StaticDir:   envStr("STATIC_DIR", ""),
		Timezone:    timezone,

		OAuthProvider:        strings.ToLower(strings.TrimSpace(envStr("OAUTH_PROVIDER", ""))),
		OAuthClientID:        envStr("OAUTH_CLIENT_ID", ""),
		OAuthClientSecret:    envStr("OAUTH_CLIENT_SECRET", ""),
		OAuthIssuerURL:       envStr("OAUTH_ISSUER_URL", ""),
		OAuthScopes:          envStr("OAUTH_SCOPES", "openid,profile,email"),
		OAuthDisplayName:     envStr("OAUTH_DISPLAY_NAME", ""),
		OAuthAutoRegister:    envBool("OAUTH_AUTO_REGISTER", true),
		OAuthAllowLocalLogin: envBool("OAUTH_ALLOW_LOCAL_LOGIN", true),
	}
}

func ParseLegacyMQTTBroker(raw string) (string, int) {
	if raw == "" {
		return "localhost", 1883
	}

	u, err := url.Parse(raw)
	if err != nil {
		return "localhost", 1883
	}

	host := u.Hostname()
	if host == "" {
		host = "localhost"
	}

	port := 1883
	if p := u.Port(); p != "" {
		if n, err := strconv.Atoi(p); err == nil {
			port = n
		}
	}

	return host, port
}

func envStr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if i, err := strconv.Atoi(v); err == nil {
			return i
		}
	}
	return fallback
}

func envFloat(key string, fallback float64) float64 {
	if v := os.Getenv(key); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			return f
		}
	}
	return fallback
}

func envBool(key string, fallback bool) bool {
	v := os.Getenv(key)
	if v == "" {
		return fallback
	}
	switch strings.ToLower(strings.TrimSpace(v)) {
	case "false", "0", "no", "off":
		return false
	default:
		return true
	}
}

// envList reads a comma-separated list, trimming entries and dropping blanks.
// An unset or empty variable yields no entries.
func envList(key string) []string {
	raw := strings.TrimSpace(os.Getenv(key))
	if raw == "" {
		return nil
	}
	parts := strings.Split(raw, ",")
	items := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			items = append(items, trimmed)
		}
	}
	if len(items) == 0 {
		return nil
	}
	return items
}

func envTimezone(key, fallback string) string {
	value := envStr(key, fallback)
	if _, err := time.LoadLocation(value); err == nil {
		return value
	}
	return fallback
}
