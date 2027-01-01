package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net/netip"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	_ "time/tzdata" // the container images need not ship timezone data

	"github.com/dodgerbluee/famOS/server/internal/logs"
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
	timezone := envTimezone("TZ", "UTC")

	return &Config{
		Port:          envPort("PORT", 8080),
		DatabasePath:  keepOldName(envStr("DATABASE_PATH", "./data/famos.db")),
		SessionSecret: envStr("SESSION_SECRET", ""),
		// This machine and Docker's own networks, where the bundled nginx runs.
		TrustedProxies: envNetworks("TRUSTED_PROXIES", "127.0.0.0/8,::1/128,172.16.0.0/12"),

		AIProvider:  envStr("AI_PROVIDER", "ollama"),
		OllamaURL:   envStr("OLLAMA_URL", "http://localhost:11434"),
		OllamaModel: envStr("OLLAMA_MODEL", "llama3.1"),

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

// oldDatabase is what the database was called before. One that has this name keeps it:
// renaming a database that is in use would lose its latest changes.
const oldDatabase = "sandershome.db"

func keepOldName(path string) string {
	if filepath.Base(path) != "famos.db" {
		return path
	}
	if _, err := os.Stat(path); !errors.Is(err, fs.ErrNotExist) {
		return path
	}
	if old := filepath.Join(filepath.Dir(path), oldDatabase); isFile(old) {
		return old
	}
	return path
}

func isFile(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Mode().IsRegular()
}

func envStr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envPort(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	port, err := strconv.Atoi(v)
	if err != nil || port < 1 || port > 65535 {
		return 0
	}
	return port
}

// Check finds what the server cannot start with. Other mistakes are in the log, and
// the default is used, so an update never stops a server that runs.
func (c *Config) Check() error {
	if c.Port == 0 {
		return fmt.Errorf("PORT=%q is not a port. Use a number from 1 to 65535, or leave it out for 8080", os.Getenv("PORT"))
	}
	return nil
}

func envFloat(key string, fallback float64) float64 {
	if v := os.Getenv(key); v != "" {
		if f, err := strconv.ParseFloat(v, 64); err == nil {
			return f
		}
		logs.Warnf("%s=%q is not a number, so %v is used", key, v, fallback)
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
	case "true", "1", "yes", "on":
		return true
	default:
		logs.Warnf("%s=%q is neither true nor false, so it counts as true", key, v)
		return true
	}
}

func envTimezone(key, fallback string) string {
	value := envStr(key, fallback)
	if _, err := time.LoadLocation(value); err != nil {
		logs.Warnf("warning: %s=%q is not a known timezone, so times are shown in %s", key, value, fallback)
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
			logs.Warnf("%s: %q is not an address or a network, so it is ignored", key, part)
		}
	}
	return networks
}
