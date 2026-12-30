package config

import (
	"log"
	"net/netip"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	_ "time/tzdata" // the container images need not ship timezone data
)

type Config struct {
	Port          int
	DatabasePath  string
	SessionSecret string
	// TrustedProxies are the networks whose X-Forwarded-For is believed.
	TrustedProxies []netip.Prefix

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

	// Music Assistant
	//
	// The server URL, access key, owning family and allowed speakers are no
	// longer environment constants: each family configures them from Settings >
	// Integrations > Music, stored per family in the database.
	//
	// MusicAssistantAllowDevOrigins additionally trusts the local Vite/dev
	// frontends for browser-originated Music Assistant calls. Production
	// deployments keep it false so only FrontendURL and same-origin requests
	// are accepted. It stays an environment switch because it is a property of
	// the deployment, not of any one family's music.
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
	legacyBroker := envStr("MQTT_BROKER", "")
	mqttHost, mqttPort := "", 1883
	if legacyBroker != "" {
		mqttHost, mqttPort = ParseLegacyMQTTBroker(legacyBroker)
	}
	timezone := envTimezone("TZ", "UTC")

	return &Config{
		Port:          envInt("PORT", 8080),
		DatabasePath:  envStr("DATABASE_PATH", "./data/sandershome.db"),
		SessionSecret: envStr("SESSION_SECRET", ""),
		// This machine and Docker's own networks, where the bundled nginx runs.
		TrustedProxies: envNetworks("TRUSTED_PROXIES", "127.0.0.0/8,::1/128,172.16.0.0/12"),

		AIProvider:  envStr("AI_PROVIDER", "ollama"),
		OllamaURL:   envStr("OLLAMA_URL", "http://localhost:11434"),
		OllamaModel: envStr("OLLAMA_MODEL", "llama3.1"),

		FrigateURL:          envStr("FRIGATE_URL", ""),
		MQTTBroker:          legacyBroker,
		MQTTHost:            envStr("MQTT_HOST", mqttHost),
		MQTTPort:            envInt("MQTT_PORT", mqttPort),
		MQTTUsername:        envStr("MQTT_USERNAME", ""),
		MQTTPassword:        envStr("MQTT_PASSWORD", ""),
		MQTTDiscoveryPrefix: envStr("MQTT_DISCOVERY_PREFIX", "homeassistant"),
		MQTTBaseTopic:       envStr("MQTT_BASE_TOPIC", "frigate"),
		MQTTClientID:        envStr("MQTT_CLIENT_ID", "sandershome"),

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
		OAuthAutoRegister:    envBool("OAUTH_AUTO_REGISTER", false),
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

func envTimezone(key, fallback string) string {
	value := envStr(key, fallback)
	if _, err := time.LoadLocation(value); err != nil {
		log.Printf("warning: %s=%q is not a known timezone, so times are shown in %s", key, value, fallback)
		return fallback
	}
	return value
}

// envNetworks reads addresses and networks separated by commas.
func envNetworks(key, fallback string) []netip.Prefix {
	var networks []netip.Prefix
	for _, part := range strings.Split(envStr(key, fallback), ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if address, err := netip.ParseAddr(part); err == nil {
			networks = append(networks, netip.PrefixFrom(address, address.BitLen()))
		} else if network, err := netip.ParsePrefix(part); err == nil {
			networks = append(networks, network)
		} else {
			log.Printf("%s: %q is not an address or a network, so it is ignored", key, part)
		}
	}
	return networks
}
