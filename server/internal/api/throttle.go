package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/config"
)

// attemptLimiter slows password and PIN guessing. It counts failures only, so
// a family that signs in correctly never meets it.
type attemptLimiter struct {
	mu       sync.Mutex
	failures map[string][]time.Time
	max      int
	window   time.Duration
}

func newAttemptLimiter(max int, window time.Duration) *attemptLimiter {
	return &attemptLimiter{failures: map[string][]time.Time{}, max: max, window: window}
}

func (l *attemptLimiter) blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return len(l.recent(key)) >= l.max
}

func (l *attemptLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.failures) > 10_000 {
		for k := range l.failures {
			l.recent(k)
		}
	}
	l.failures[key] = append(l.recent(key), time.Now())
}

func (l *attemptLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.failures, key)
}

func (l *attemptLimiter) recent(key string) []time.Time {
	kept := l.failures[key][:0]
	for _, at := range l.failures[key] {
		if time.Since(at) < l.window {
			kept = append(kept, at)
		}
	}
	if len(kept) == 0 {
		delete(l.failures, key)
		return nil
	}
	l.failures[key] = kept
	return kept
}

// clientIP is the address used to count failures. A forwarded address is only
// believed when the connection came from a trusted proxy. Each proxy adds the
// address that it saw at the end, so the visitor is the last one that is not a
// trusted proxy too; anything before that can be made up.
func clientIP(r *http.Request, trusted []netip.Prefix) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	isTrusted := func(address string) bool {
		parsed, err := netip.ParseAddr(address)
		return err == nil && slices.ContainsFunc(trusted, func(network netip.Prefix) bool { return network.Contains(parsed.Unmap()) })
	}
	hops := strings.Split(r.Header.Get("X-Forwarded-For"), ",")
	for i := len(hops) - 1; i >= 0 && isTrusted(host); i-- {
		hop := strings.TrimSpace(hops[i])
		if net.ParseIP(hop) == nil {
			break
		}
		host = hop
	}
	return host
}

// signInLimiter counts failures twice: per address, and per account from
// anywhere, so changing address does not buy more guesses. A browser that has
// signed in to the account before has a count of its own, so someone else's
// guessing cannot lock the owner out.
type signInLimiter struct {
	mu         sync.Mutex
	perAddress *attemptLimiter
	perAccount *attemptLimiter
	secret     string
	proxies    []netip.Prefix
}

const deviceCookie = "known_device"

func newSignInLimiter(cfg *config.Config) *signInLimiter {
	return &signInLimiter{perAddress: newAttemptLimiter(8, 15*time.Minute), perAccount: newAttemptLimiter(25, 15*time.Minute), secret: cfg.SessionSecret, proxies: cfg.TrustedProxies}
}

// source is where a try came from, and whether that browser is known.
func (l *signInLimiter) source(r *http.Request, account string) (string, bool) {
	for _, cookie := range r.CookiesNamed(deviceCookie) {
		id, signature, _ := strings.Cut(cookie.Value, ".")
		if hmac.Equal([]byte(signature), []byte(l.sign(id, account))) {
			return "device " + id + "|" + account, true
		}
	}
	return clientIP(r, l.proxies) + "|" + account, false
}

func (l *signInLimiter) sign(id, account string) string {
	mac := hmac.New(sha256.New, []byte("known device\n"+l.secret))
	mac.Write([]byte(id + "\n" + account))
	return hex.EncodeToString(mac.Sum(nil))
}

func (l *signInLimiter) remember(w http.ResponseWriter, r *http.Request, account string) {
	id := uuid.NewString()
	http.SetCookie(w, &http.Cookie{
		Name: deviceCookie, Value: id + "." + l.sign(id, account), Path: "/api/auth", HttpOnly: true,
		Secure: auth.IsHTTPS(r), SameSite: http.SameSiteLaxMode, MaxAge: 365 * 24 * 60 * 60,
	})
}

// take counts a try before the password is looked at, so a burst sent at once
// gets no more guesses than the same tries one by one. A right password hands
// it back through reset.
func (l *signInLimiter) take(r *http.Request, account string) bool {
	source, known := l.source(r, account)
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.perAddress.blocked(source) || (!known && l.perAccount.blocked(account)) {
		return false
	}
	l.perAddress.fail(source)
	if !known {
		l.perAccount.fail(account)
	}
	return true
}

func (l *signInLimiter) reset(r *http.Request, account string) {
	source, known := l.source(r, account)
	l.perAddress.reset(source)
	if !known {
		l.perAccount.reset(account)
	}
}

func writeTooManyTries(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "900")
	writeError(w, http.StatusTooManyRequests, "too many tries, wait 15 minutes and try again")
}
