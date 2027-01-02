package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/go-chi/chi/v5"
)

// The name ends in _secret, so the settings never show what is in it.
const cameraCodesKey = "camera_codes_secret"

// cameraOpenFor is how long a camera stays open after it was last watched. The
// page closes it sooner, as soon as someone leaves it.
const cameraOpenFor = 2 * time.Minute

var (
	cameraCode = regexp.MustCompile(`^[0-9]{4,8}$`)
	cameraName = regexp.MustCompile(`^[A-Za-z0-9_-]{1,128}$`)
)

// cameraCodes keeps the live picture of a camera behind a code. The code opens
// it for one signed-in browser or wall screen.
type cameraCodes struct {
	db     *db.DB
	hub    *Hub
	now    func() time.Time
	mu     sync.Mutex
	opened map[openCamera]time.Time // when it was last watched
	tries  *attemptLimiter
	edit   sync.Mutex
}

type openCamera struct{ session, camera string }

func newCameraCodes(database *db.DB, hub *Hub) *cameraCodes {
	return &cameraCodes{db: database, hub: hub, now: time.Now, opened: map[openCamera]time.Time{}, tries: newAttemptLimiter(8, 15*time.Minute)}
}

// hashes are the codes by camera.
func (c *cameraCodes) hashes() (map[string]string, error) {
	hashes := map[string]string{}
	var raw string
	err := c.db.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, cameraCodesKey).Scan(c.db.Secret(&raw))
	if errors.Is(err, sql.ErrNoRows) {
		return hashes, nil
	}
	if err != nil {
		return nil, err
	}
	return hashes, json.Unmarshal([]byte(raw), &hashes)
}

// mayWatch is false for a camera with a code that was not entered here, and when
// the codes cannot be read. Watching keeps the camera open.
func (c *cameraCodes) mayWatch(r *http.Request, camera string, watching bool) bool {
	hashes, err := c.hashes()
	if err != nil {
		logs.Errorf("read camera codes: %v", err)
		return false
	}
	if hashes[camera] == "" {
		return true
	}
	user := auth.UserFromContext(r.Context())
	if user == nil {
		return false
	}
	key := openCamera{user.SessionID, camera}
	c.mu.Lock()
	defer c.mu.Unlock()
	last, ok := c.opened[key]
	if !ok || c.now().Sub(last) > cameraOpenFor {
		delete(c.opened, key)
		return false
	}
	if watching {
		c.opened[key] = c.now()
	}
	return true
}

// mayWatchEntity is for Home Assistant, which has the cameras of Frigate under
// the same names.
func (c *cameraCodes) mayWatchEntity(r *http.Request, entity string) bool {
	hashes, err := c.hashes()
	if err != nil {
		logs.Errorf("read camera codes: %v", err)
		return false
	}
	for camera := range hashes {
		if entity == cameraEntity(camera) && !c.mayWatch(r, camera, true) {
			return false
		}
	}
	return true
}

func cameraEntity(camera string) string {
	return "camera." + strings.ReplaceAll(strings.ToLower(camera), "-", "_")
}

func (c *cameraCodes) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !c.mayWatch(r, chi.URLParam(r, "name"), false) {
			writeError(w, http.StatusForbidden, "this camera needs its code")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (c *cameraCodes) watching(r *http.Request) bool {
	return c.mayWatch(r, chi.URLParam(r, "name"), true)
}

// List names the cameras that need a code.
func (c *cameraCodes) List(w http.ResponseWriter, r *http.Request) {
	user := auth.UserFromContext(r.Context())
	if !auth.HasPermission(user, "cameras.view") && !auth.HasPermission(user, "smart.view") {
		writeError(w, http.StatusForbidden, "insufficient permissions")
		return
	}
	hashes, err := c.hashes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the camera codes")
		return
	}
	names := make([]string, 0, len(hashes))
	for camera := range hashes {
		names = append(names, camera)
	}
	slices.Sort(names)
	writeJSON(w, http.StatusOK, names)
}

// take counts a try before the code is looked at, so many at once do not get more.
func (c *cameraCodes) take(key string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.tries.blocked(key) {
		return false
	}
	c.tries.fail(key)
	return true
}

func (c *cameraCodes) Open(w http.ResponseWriter, r *http.Request) {
	camera, user := chi.URLParam(r, "name"), auth.UserFromContext(r.Context())
	var req struct{ Code string }
	if user == nil || readSmallJSON(r, &req) != nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	hashes, err := c.hashes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the camera codes")
		return
	}
	hash := hashes[camera]
	if hash == "" {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
		return
	}
	// By person, so signing in again does not buy more tries.
	key := user.MemberID + "|" + camera
	if tooBusy(w) {
		return
	}
	if !c.take(key) {
		writeTooManyTries(w)
		return
	}
	right, busy := auth.CheckPassword(hash, req.Code)
	if busy != nil {
		writeBusy(w)
		return
	}
	if !right {
		writeError(w, http.StatusForbidden, "That is not the code.")
		return
	}
	c.tries.reset(key)
	c.mu.Lock()
	for other, last := range c.opened {
		if c.now().Sub(last) > cameraOpenFor {
			delete(c.opened, other)
		}
	}
	c.opened[openCamera{user.SessionID, camera}] = c.now()
	c.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

func (c *cameraCodes) Close(w http.ResponseWriter, r *http.Request) {
	if user := auth.UserFromContext(r.Context()); user != nil {
		c.mu.Lock()
		delete(c.opened, openCamera{user.SessionID, chi.URLParam(r, "name")})
		c.mu.Unlock()
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// Set gives a camera a code, or takes it away when the code is empty.
func (c *cameraCodes) Set(w http.ResponseWriter, r *http.Request) {
	camera := chi.URLParam(r, "name")
	var req struct{ Code *string }
	if !cameraName.MatchString(camera) || readSmallJSON(r, &req) != nil || req.Code == nil {
		writeError(w, http.StatusBadRequest, "invalid request")
		return
	}
	if *req.Code != "" && !cameraCode.MatchString(*req.Code) {
		writeError(w, http.StatusBadRequest, "use 4 to 8 digits for the code")
		return
	}
	c.edit.Lock()
	defer c.edit.Unlock()
	hashes, err := c.hashes()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not read the camera codes")
		return
	}
	delete(hashes, camera)
	if *req.Code != "" {
		if hashes[camera], err = auth.HashPassword(*req.Code); err != nil {
			writeHashError(w, err)
			return
		}
	}
	encoded, _ := json.Marshal(hashes)
	if _, err := c.db.Exec(`INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		cameraCodesKey, c.db.Seal(string(encoded))); err != nil {
		writeError(w, http.StatusInternalServerError, "could not save the code")
		return
	}
	// Whoever is watching with the code from before has to enter the new one.
	c.mu.Lock()
	for key := range c.opened {
		if key.camera == camera {
			delete(c.opened, key)
		}
	}
	c.mu.Unlock()
	c.hub.Broadcast("settings_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
