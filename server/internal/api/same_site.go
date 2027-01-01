package api

import (
	"net/http"
	"net/url"
	"strings"
)

// refuseOtherSites stops a page from elsewhere, such as another app on the same
// machine, from changing things with the visitor's own sign-in. Scripts and apps
// that are not browsers send no origin and are not affected.
func refuseOtherSites(ownAddresses ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions && !fromOwnPage(r, ownAddresses) {
				writeError(w, http.StatusForbidden, "this request came from another site. If this is Horizon itself, set FRONTEND_URL to the address in your browser")
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

func fromOwnPage(r *http.Request, ownAddresses []string) bool {
	origin := r.Header.Get("Origin")
	from := r.Header.Get("Sec-Fetch-Site")
	if origin == "" {
		return from == "" || from == "same-origin" || from == "none" // Only browsers send this, and name what asks.
	}
	if from == "same-origin" {
		return true
	}
	page, err := url.Parse(origin)
	if err != nil || page.Host == "" {
		return false
	}
	if strings.EqualFold(page.Host, r.Host) || strings.EqualFold(page.Host, r.Header.Get("X-Forwarded-Host")) {
		return true
	}
	for _, address := range ownAddresses {
		if own, err := url.Parse(address); err == nil && strings.EqualFold(own.Scheme+"://"+own.Host, origin) {
			return true
		}
	}
	return false
}
