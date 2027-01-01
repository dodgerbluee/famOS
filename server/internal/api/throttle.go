package api

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/maphash"
	"net"
	"net/http"
	"net/netip"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

// attemptLimiter slows password and PIN guessing. It counts failures only, so
// a family that signs in correctly never meets it. The counts are in a fixed
// number of places, chosen by a secret hash. A flood of made-up names then takes no
// memory, cannot push out the count of a real one, and is spread too thin to block
// everyone.
type attemptLimiter struct {
	mu     sync.Mutex
	seed   maphash.Seed
	counts []attempts
	max    uint32
	window time.Duration
}

type attempts struct {
	count uint32
	ends  int64 // in Unix seconds
}

const attemptPlaces = 1 << 17

func newAttemptLimiter(max uint32, window time.Duration) *attemptLimiter {
	return &attemptLimiter{seed: maphash.MakeSeed(), counts: make([]attempts, attemptPlaces), max: max, window: window}
}

// place finds the count of key, which starts again when its time is over.
func (l *attemptLimiter) place(key string) *attempts {
	place := &l.counts[maphash.String(l.seed, key)%uint64(len(l.counts))]
	if time.Now().Unix() >= place.ends {
		*place = attempts{}
	}
	return place
}

func (l *attemptLimiter) blocked(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.place(key).count >= l.max
}

func (l *attemptLimiter) fail(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	place := l.place(key)
	if place.count == 0 {
		place.ends = time.Now().Add(l.window).Unix()
	}
	if place.count < l.max {
		place.count++
	}
}

func (l *attemptLimiter) reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	*l.place(key) = attempts{}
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
// signed in to the account before has a count of its own, and an address that has is
// not held up by the count of the account, so someone else's guessing cannot lock
// the owner out.
type signInLimiter struct {
	mu         sync.Mutex
	perAddress *attemptLimiter
	perAccount *attemptLimiter
	trusted    *sourceSet
	secret     string
	db         *db.DB
	proxies    []netip.Prefix
}

const deviceCookie = "known_device"

func newSignInLimiter(cfg *config.Config, database *db.DB) *signInLimiter {
	return &signInLimiter{perAddress: newAttemptLimiter(8, 15*time.Minute), perAccount: newAttemptLimiter(25, 15*time.Minute), trusted: &sourceSet{seed: maphash.MakeSeed()}, secret: cfg.SessionSecret, db: database, proxies: cfg.TrustedProxies}
}

// source is where a try came from, and whether that browser or address is known.
// Nothing is, once the password, the role or the enabled state changed since.
func (l *signInLimiter) source(r *http.Request, account string) (source, mark string, known bool) {
	since := l.since(account)
	for _, cookie := range r.CookiesNamed(deviceCookie) {
		if id, ok := l.knownBrowser(cookie.Value, since); ok {
			source = "device " + id + "|" + account
			return source, source + since, true
		}
	}
	source = network(clientIP(r, l.proxies)) + "|" + account
	return source, source + since, l.trusted.has(source + since)
}

// since changes with the person, the password, the role and the enabled state.
func (l *signInLimiter) since(account string) string {
	var id, hash string
	var changes int64
	_ = l.db.QueryRow(`SELECT id, COALESCE(password_hash, ''), access_changes FROM family_members WHERE LOWER(username) = LOWER(?) AND username != ''`, account).Scan(&id, &hash, &changes)
	return fmt.Sprintf("\n%s %s %d", id, auth.HashSecret(hash)[:16], changes)
}

// network is what one visitor can pick addresses from: with IPv6 that is a whole /64.
func network(address string) string {
	parsed, err := netip.ParseAddr(address)
	if err != nil || !parsed.Unmap().Is6() {
		return address
	}
	prefix, err := parsed.WithZone("").Prefix(64)
	if err != nil {
		return address
	}
	return prefix.String()
}

const knownFor = 365 * 24 * time.Hour

// sign covers JSON, in which no value can pass for another.
func (l *signInLimiter) sign(id string, expires int64, since string) string {
	payload, _ := json.Marshal(struct {
		Browser string `json:"browser"`
		Expires int64  `json:"expires"`
		Since   string `json:"since"`
	}{id, expires, since})
	mac := hmac.New(sha256.New, []byte("known browser\n"+l.secret))
	mac.Write(payload)
	return hex.EncodeToString(mac.Sum(nil))
}

// knownBrowser reads the cookie that remember sets.
func (l *signInLimiter) knownBrowser(cookie, since string) (id string, ok bool) {
	parts := strings.Split(cookie, ".")
	if len(parts) != 3 {
		return "", false
	}
	expires, err := strconv.ParseInt(parts[1], 10, 64)
	return parts[0], err == nil && time.Now().Unix() < expires && hmac.Equal([]byte(parts[2]), []byte(l.sign(parts[0], expires, since)))
}

// remember is for a browser where the right password was just typed. Its address
// counts as known from here too.
func (l *signInLimiter) remember(w http.ResponseWriter, r *http.Request, account string) {
	since := l.since(account)
	l.trusted.add(network(clientIP(r, l.proxies)) + "|" + account + since)
	id, expires := uuid.NewString(), time.Now().Add(knownFor).Unix()
	http.SetCookie(w, &http.Cookie{
		Name: deviceCookie, Value: fmt.Sprintf("%s.%d.%s", id, expires, l.sign(id, expires, since)), Path: "/api/auth", HttpOnly: true,
		Secure: auth.IsHTTPS(r), SameSite: http.SameSiteLaxMode, MaxAge: int(knownFor / time.Second),
	})
}

// take counts a try before the password is looked at, so a burst sent at once
// gets no more guesses than the same tries one by one. A right password hands
// it back through reset.
func (l *signInLimiter) take(r *http.Request, account string) bool {
	source, _, known := l.source(r, account)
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
	source, mark, known := l.source(r, account)
	l.perAddress.reset(source)
	if !known {
		l.perAccount.reset(account)
	}
	l.trusted.add(mark)
}

// takeSignedIn counts the password that someone who is signed in types again. It has
// a count of its own, so strangers at the sign-in page cannot use it up.
func (l *signInLimiter) takeSignedIn(sessionID string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.perAddress.blocked("session " + sessionID) {
		return false
	}
	l.perAddress.fail("session " + sessionID)
	return true
}

// sourceSet remembers from where people signed in, until a restart. It has a fixed
// size too; only a right password adds to it, so strangers cannot push anyone out.
type sourceSet struct {
	mu    sync.Mutex
	seed  maphash.Seed
	marks [1 << 14]uint64
}

func (s *sourceSet) add(source string) {
	mark := maphash.String(s.seed, source)
	s.mu.Lock()
	defer s.mu.Unlock()
	s.marks[mark%uint64(len(s.marks))] = mark
}

func (s *sourceSet) has(source string) bool {
	mark := maphash.String(s.seed, source)
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.marks[mark%uint64(len(s.marks))] == mark
}

// longestUsername is far more than anyone types.
const longestUsername = 100

// checkUsername cleans up a username that someone chooses.
func checkUsername(username *string) error {
	if utf8.RuneCountInString(strings.TrimSpace(*username)) > longestUsername {
		return fmt.Errorf("a username can be at most %d characters", longestUsername)
	}
	if strings.ContainsFunc(strings.TrimSpace(*username), unicode.IsControl) {
		return errors.New("a username cannot have line breaks or other invisible characters")
	}
	return cleanTitle(username, "a username")
}

// tooBusy answers the request itself when so many passwords are being checked that
// another would have to wait too long. The try is not counted.
func tooBusy(w http.ResponseWriter) bool {
	if auth.Busy() {
		writeBusy(w)
		return true
	}
	return false
}

func writeBusy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "5")
	writeError(w, http.StatusServiceUnavailable, auth.ErrBusy.Error())
}

func writeHashError(w http.ResponseWriter, err error) {
	if errors.Is(err, auth.ErrBusy) {
		writeBusy(w)
		return
	}
	writeError(w, http.StatusInternalServerError, "failed to hash password")
}

func writeTooManyTries(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "900")
	writeError(w, http.StatusTooManyRequests, "too many tries, wait 15 minutes and try again")
}
