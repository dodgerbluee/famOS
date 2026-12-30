package api

import (
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5/middleware"
	"github.com/sandershome/server/internal/config"
	"github.com/sandershome/server/internal/db"
)

// connectedServices says which pages have something behind them, so a menu can
// leave out the rest. It gives no addresses.
func connectedServices(database *db.DB, cfg *config.Config, familyID string, hasLocation bool) map[string]bool {
	set := func(query string, args ...any) bool {
		var found bool
		return database.QueryRow(`SELECT EXISTS(`+query+`)`, args...).Scan(&found) == nil && found
	}
	const setting = `SELECT 1 FROM app_settings WHERE key IN (?, ?) AND TRIM(value, ' "') != ''`
	return map[string]bool{
		"weather": hasLocation,
		"cameras": cfg.FrigateURL != "" || set(setting, "frigate_url", ""),
		"homelab": set(setting, "gatus_url", "seerr_url"),
		"smart":   set(`SELECT 1 FROM smart_home WHERE family_id = ? AND base_url != ''`, familyID),
		"music":   set(`SELECT 1 FROM music_servers WHERE family_id = ? AND enabled = 1`, familyID),
	}
}

// announceSettings tells open screens to read the settings again after a change
// under path, so a page appears in the menu once its service is connected.
func announceSettings(hub *Hub, path string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodGet || !strings.HasPrefix(r.URL.Path, path) {
				next.ServeHTTP(w, r)
				return
			}
			recorded := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
			next.ServeHTTP(recorded, r)
			if recorded.Status() < 300 {
				hub.Broadcast("settings_updated", nil)
			}
		})
	}
}
