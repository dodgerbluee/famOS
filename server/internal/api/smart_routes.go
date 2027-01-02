package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type smartAPI struct {
	db     *db.DB
	caches sync.Map // family ID to *areaCache
}

// smartRequest is what every Smart handler needs to know about who asks.
type smartRequest struct {
	w      http.ResponseWriter
	r      *http.Request
	family string
	// guest is everyone but an admin: wall screens, and people an admin gave
	// access. They never see private icons, hidden devices or the address.
	guest    bool
	mode     string // "control", "view", or "admin" for no guests at all
	conn     smartConnection
	bindings map[string]string
	raw      string // bindings as stored
	cache    *areaCache
}

func (q *smartRequest) fail(status int, message string) { writeError(q.w, status, message) }
func (q *smartRequest) broken()                         { q.fail(500, "Could not access Smart settings") }

func smartRoutes(database *db.DB) func(chi.Router) {
	h := &smartAPI{db: database}
	return func(r chi.Router) {
		r.Get("/access", h.open(false, "", h.access))
		r.Get("/camera", h.open(false, "view", h.camera))
		r.Get("/dashboard", h.open(false, "view", h.settings))
		r.Get("/house-photo", h.open(false, "view", h.housePhoto))
		r.Get("/house-photo/{version}", h.open(false, "view", h.housePhotoImage))
		r.Get("/areas", h.open(false, "view", h.areas))
		r.Get("/flights", h.open(false, "view", h.flights))
		r.Post("/volume", h.open(false, "control", h.volume))
		r.Post("/control", h.open(false, "control", h.control))
		r.Get("/settings", h.open(true, "", h.settings))
		r.Put("/access", h.open(true, "", h.setAccess))
		r.Put("/profile", h.open(true, "", h.setProfile))
		r.Put("/marker", h.open(true, "", h.setMarker))
		r.Put("/bindings", h.open(true, "", h.setBindings))
		r.Put("/connection", h.open(true, "", h.connect))
		r.Post("/connection/test", h.open(true, "", h.testConnection))
		r.Delete("/connection", h.open(true, "", h.disconnect))
	}
}

// guestMode is what someone who is not an admin may do. The choice for wall
// screens applies to those; a person has only their own permissions.
func guestMode(user *auth.UserInfo, wallScreens string) string {
	mode := "control"
	if user.SessionType == "kiosk" {
		mode = wallScreens
	}
	if mode == "control" && !auth.HasPermission(user, "smart.control") {
		mode = "view"
	}
	return mode
}

// open checks who asks and loads the family's setup. need is what a guest must
// be allowed to do: "view", "control", or nothing.
func (h *smartAPI) open(adminOnly bool, need string, next func(*smartRequest)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		user := auth.UserFromContext(r.Context())
		if user == nil || user.FamilyID == "" || (user.Role == "kiosk") != (user.SessionType == "kiosk") || !auth.HasPermission(user, "smart.view") {
			writeError(w, 403, "Smart access denied")
			return
		}
		q := &smartRequest{w: w, r: r, family: user.FamilyID, guest: user.Role != "admin", mode: "control", raw: "{}"}
		if q.guest && adminOnly {
			q.fail(403, "Admin login required")
			return
		}
		if r.Method != "GET" && r.Method != "DELETE" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
			q.fail(415, "JSON required")
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
		err := h.db.QueryRowContext(r.Context(), "SELECT base_url, token, kiosk_mode, bindings FROM smart_home WHERE family_id=?", q.family).Scan(&q.conn.URL, h.db.Secret(&q.conn.Token), &q.mode, &q.raw)
		if err != nil && !errors.Is(err, sql.ErrNoRows) || json.Unmarshal([]byte(q.raw), &q.bindings) != nil {
			q.broken()
			return
		}
		if q.guest {
			q.mode = guestMode(user, q.mode)
			if need != "" && q.mode != "control" && q.mode != need {
				q.fail(403, "Smart access restricted")
				return
			}
		}
		cached, _ := h.caches.LoadOrStore(q.family, &areaCache{})
		q.cache = cached.(*areaCache)
		next(q)
	}
}

func (h *smartAPI) save(q *smartRequest, query string, args ...any) {
	if _, err := h.db.ExecContext(q.r.Context(), query, args...); err != nil {
		q.broken()
		return
	}
	h.done(q)
}

func (h *smartAPI) done(q *smartRequest) {
	h.caches.Delete(q.family)
	writeJSON(q.w, 200, map[string]bool{"ok": true})
}

func (h *smartAPI) access(q *smartRequest) {
	writeJSON(q.w, 200, map[string]string{"mode": q.mode, "revision": smartRevision(q.mode, q.raw, q.conn.URL)})
}

func (h *smartAPI) camera(q *smartRequest) {
	q.conn.camera(q.w, q.r, q.bindings, q.guest, &q.cache.streams)
}

func (h *smartAPI) setAccess(q *smartRequest) {
	var req struct{ Mode string }
	if readJSON(q.r, &req) != nil || (req.Mode != "admin" && req.Mode != "view" && req.Mode != "control") {
		q.fail(400, "Invalid kiosk access")
		return
	}
	h.save(q, "INSERT INTO smart_home(family_id,kiosk_mode) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET kiosk_mode=excluded.kiosk_mode", q.family, req.Mode)
}

func (h *smartAPI) settings(q *smartRequest) {
	var profile string
	err := h.db.QueryRowContext(q.r.Context(), "SELECT profile FROM smart_home WHERE family_id=?", q.family).Scan(&profile)
	if errors.Is(err, sql.ErrNoRows) {
		profile = "null"
	} else if err != nil {
		q.broken()
		return
	}
	endpoint := q.conn.URL
	if q.guest {
		endpoint = ""
		for key := range q.bindings {
			if strings.HasPrefix(key, "marker:") {
				if _, ok := readMarker(q.bindings, key, true); !ok {
					delete(q.bindings, key)
				}
			}
		}
	}
	writeJSON(q.w, 200, map[string]any{"url": endpoint, "connected": q.conn.Token != "", "mode": q.mode, "profile": json.RawMessage(profile), "bindings": q.bindings})
}

// exterior is the photo of the outside of the house from the Smart home file, or
// nothing. Everything behind a room belongs to that room, so it has no room.
func (h *smartAPI) exterior(q *smartRequest) (kind string, picture []byte, err error) {
	var data string
	err = h.db.QueryRowContext(q.r.Context(), `SELECT json_extract(photo.value, '$.image')
		FROM smart_home, json_each(smart_home.profile, '$.photos') photo
		WHERE family_id=? AND json_type(photo.value, '$.image')='text' AND json_extract(photo.value, '$.room') IS NULL
		ORDER BY photo.key LIMIT 1`, q.family).Scan(&data)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, err
	}
	head, body, _ := strings.Cut(data, ";base64,")
	picture, err = base64.StdEncoding.DecodeString(body)
	kind = http.DetectContentType(picture)
	if err != nil || !strings.HasPrefix(head, "data:image/") || kind != "image/jpeg" && kind != "image/png" && kind != "image/webp" {
		return "", nil, nil
	}
	return kind, picture, nil
}

// housePhoto says where Home finds the photo. The address changes with the photo.
func (h *smartAPI) housePhoto(q *smartRequest) {
	_, picture, err := h.exterior(q)
	if err != nil {
		q.broken()
		return
	}
	address := ""
	if picture != nil {
		address = fmt.Sprintf("/api/smart/house-photo/%x", sha256.Sum256(picture))
	}
	writeJSON(q.w, 200, map[string]string{"url": address})
}

func (h *smartAPI) housePhotoImage(q *smartRequest) {
	kind, picture, err := h.exterior(q)
	if err != nil {
		q.broken()
		return
	}
	if picture == nil {
		q.fail(404, "There is no photo of the house")
		return
	}
	q.w.Header().Set("Content-Type", kind)
	q.w.Header().Set("X-Content-Type-Options", "nosniff")
	q.w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = q.w.Write(picture)
}

func (h *smartAPI) setProfile(q *smartRequest) {
	var raw json.RawMessage
	var profile struct {
		Version int
		Rooms   []string
		Views   []json.RawMessage
	}
	if readJSON(q.r, &raw) != nil || json.Unmarshal(raw, &profile) != nil || profile.Version != 1 || len(profile.Rooms) == 0 || len(profile.Views) == 0 {
		q.fail(400, "Choose a valid Smart home file")
		return
	}
	h.save(q, "INSERT INTO smart_home(family_id,profile) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET profile=excluded.profile", q.family, string(raw))
}

// setMarker updates one marker without replacing another admin's device permissions.
func (h *smartAPI) setMarker(q *smartRequest) {
	var change struct {
		Key   string
		Value *string
	}
	if readJSON(q.r, &change) != nil || !markerKey.MatchString(change.Key) {
		q.fail(400, "Invalid icon")
		return
	}
	if change.Value != nil {
		var marker smartMarker
		if len(*change.Value) > 4096 || json.Unmarshal([]byte(*change.Value), &marker) != nil || !marker.valid() {
			q.fail(400, "Invalid icon source")
			return
		}
		if marker.Kind != "sound" {
			areas, err := q.cache.snapshot(q.r.Context(), q.conn)
			if err != nil {
				q.fail(502, "Could not check camera assignment")
				return
			}
			if !marker.cameraInRoom(areas, q.bindings) {
				q.fail(400, "Assign this camera to the room first")
				return
			}
		}
	}
	patch, _ := json.Marshal(map[string]*string{change.Key: change.Value})
	var updated string
	if err := h.db.QueryRowContext(q.r.Context(), "UPDATE smart_home SET bindings=json_patch(bindings,?) WHERE family_id=? RETURNING bindings", string(patch), q.family).Scan(&updated); err != nil {
		q.broken()
		return
	}
	writeJSON(q.w, 200, json.RawMessage(updated))
}

func (h *smartAPI) setBindings(q *smartRequest) {
	var binding map[string]string
	if readJSON(q.r, &binding) != nil || binding == nil {
		q.fail(400, "Invalid mappings")
		return
	}
	b, _ := json.Marshal(binding)
	h.save(q, "INSERT INTO smart_home(family_id,bindings) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET bindings=excluded.bindings", q.family, string(b))
}

func (h *smartAPI) disconnect(q *smartRequest) {
	h.save(q, "UPDATE smart_home SET base_url='',token='',bindings='{}' WHERE family_id=?", q.family)
}

const areasUnreadable = "Could not read Home Assistant areas. Check the server URL, token and template access."

// typed reads a connection from a form. A token left empty is the saved one, which
// goes only to the server that it was saved for.
func (h *smartAPI) typed(q *smartRequest) (next smartConnection, ok bool) {
	if readJSON(q.r, &next) != nil {
		q.fail(400, "Invalid connection")
		return next, false
	}
	next.URL = strings.TrimRight(strings.TrimSpace(next.URL), "/")
	next.Token = strings.TrimSpace(next.Token)
	if next.Token == "" && q.conn.Token != "" {
		if err := service.CheckKeptKey(q.conn.Token, q.conn.URL, next.URL); err != nil {
			q.fail(400, err.Error())
			return next, false
		}
		next.Token = q.conn.Token
	}
	u, err := url.Parse(next.URL)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") || next.Token == "" {
		q.fail(400, "Enter the Home Assistant base URL and access token")
		return next, false
	}
	return next, true
}

// testConnection tries a connection without saving it.
func (h *smartAPI) testConnection(q *smartRequest) {
	next, ok := h.typed(q)
	if !ok {
		return
	}
	if _, err := (&areaCache{}).snapshot(q.r.Context(), next); err != nil {
		writeJSON(q.w, 200, map[string]any{"ok": false, "msg": areasUnreadable})
		return
	}
	writeJSON(q.w, 200, map[string]any{"ok": true, "msg": "Home Assistant answers and accepts the token"})
}

func (h *smartAPI) connect(q *smartRequest) {
	next, ok := h.typed(q)
	if !ok {
		return
	}
	// A cache of its own, so a failed try cannot disturb the working connection.
	if _, err := (&areaCache{}).snapshot(q.r.Context(), next); err != nil {
		q.fail(502, areasUnreadable)
		return
	}
	h.save(q, "INSERT INTO smart_home(family_id,base_url,token) VALUES(?,?,?) ON CONFLICT(family_id) DO UPDATE SET base_url=excluded.base_url,token=excluded.token,bindings=CASE WHEN base_url=excluded.base_url THEN bindings ELSE '{}' END", q.family, next.URL, h.db.Seal(next.Token))
}

func (h *smartAPI) areas(q *smartRequest) {
	if q.conn.Token == "" {
		q.fail(409, "Connect Home Assistant first")
		return
	}
	areas, err := q.cache.snapshot(q.r.Context(), q.conn)
	if err != nil {
		q.fail(502, areasUnreadable)
		return
	}
	if q.guest {
		areas = guestAreas(areas, q.bindings)
	}
	writeJSON(q.w, 200, areas)
}

// guestAreas leaves out what only an admin should see.
func guestAreas(areas []smartArea, bindings map[string]string) []smartArea {
	sharedVolumes := map[string]bool{}
	for key := range bindings {
		if m, ok := readMarker(bindings, key, true); ok && m.Kind == "sound" && bindings["hide:"+m.Sound] != "1" {
			sharedVolumes[m.volumeID(areas)] = true
		}
	}
	shown := func(e smartEntity) bool {
		domain, _, _ := strings.Cut(e.ID, ".")
		switch domain {
		case "device_tracker":
			// Only the chosen vehicle, or an automatic Tesla candidate, belongs on a shared screen.
			if chosen := bindings["tesla:tracker"]; chosen != "" && chosen != e.ID || chosen == "" && e.Kind != "tesla_tracker" {
				return false
			}
		case "number":
			if !sharedVolumes[e.ID] {
				return false
			}
		case "camera":
			return false
		case "media_player":
			if !linkedSound(bindings, e.ID, true) {
				return false
			}
		}
		return bindings["hide:"+e.ID] != "1"
	}
	visible := make([]smartArea, len(areas))
	for i, area := range areas {
		visible[i] = area
		visible[i].Entities = []smartEntity{}
		for _, e := range area.Entities {
			if shown(e) {
				visible[i].Entities = append(visible[i].Entities, e)
			}
		}
	}
	return visible
}

func (h *smartAPI) volume(q *smartRequest) {
	var cmd struct {
		Key     string
		Percent *int
		ID      string
	}
	if readJSON(q.r, &cmd) != nil || cmd.Percent == nil || *cmd.Percent < 0 || *cmd.Percent > 100 {
		q.fail(400, "Invalid volume")
		return
	}
	m, ok := readMarker(q.bindings, cmd.Key, q.guest)
	if !ok || m.Kind != "sound" || !m.valid() || m.Sound == "" || q.conn.Token == "" {
		q.fail(403, "Sound control unavailable")
		return
	}
	areas, err := q.cache.snapshot(q.r.Context(), q.conn)
	if err != nil {
		q.fail(502, "Cannot check volume")
		return
	}
	id := m.volumeID(areas)
	if id == "" || id != cmd.ID || q.bindings["hide:"+id] == "1" || q.bindings["hide:"+m.Sound] == "1" || q.guest && (q.bindings["admin:"+id] == "1" || q.bindings["admin:"+m.Sound] == "1") {
		q.fail(403, "Volume unavailable")
		return
	}
	path := "services/number/set_value"
	payload := map[string]any{"entity_id": id, "value": *cmd.Percent}
	if strings.HasPrefix(id, "media_player.") {
		path = "services/media_player/volume_set"
		payload = map[string]any{"entity_id": id, "volume_level": float64(*cmd.Percent) / 100}
	}
	if err := q.conn.post(q.r.Context(), path, payload, nil); err != nil {
		q.fail(502, "Home Assistant could not set volume")
		return
	}
	h.done(q)
}

func (h *smartAPI) control(q *smartRequest) {
	var cmd struct {
		ID string
		On *bool
	}
	if readJSON(q.r, &cmd) != nil || cmd.On == nil || !controlID.MatchString(cmd.ID) || q.conn.Token == "" {
		q.fail(400, "Invalid device command")
		return
	}
	player := strings.HasPrefix(cmd.ID, "media_player.")
	linked := linkedSound(q.bindings, cmd.ID, q.guest)
	if (player && !linked) || q.bindings["hide:"+cmd.ID] == "1" || (q.guest && q.bindings["admin:"+cmd.ID] == "1") {
		q.fail(403, "Device access denied")
		return
	}
	if q.guest {
		areas, err := q.cache.snapshot(q.r.Context(), q.conn)
		if err != nil {
			q.fail(502, "Could not verify device")
			return
		}
		if !guestMaySwitch(areas, q.bindings, cmd.ID, linked) {
			q.fail(403, "Device not available")
			return
		}
	}
	domain, _, _ := strings.Cut(cmd.ID, ".")
	action := "turn_off"
	if *cmd.On {
		action = "turn_on"
	}
	if player {
		action = "media_stop"
		if *cmd.On {
			action = "media_play"
		}
	}
	if err := q.conn.post(q.r.Context(), "services/"+domain+"/"+action, map[string]string{"entity_id": cmd.ID}, nil); err != nil {
		q.fail(502, "Home Assistant could not update the device")
		return
	}
	h.done(q)
}

// guestMaySwitch is true for a device that works and stands in a room, belongs
// to a shared icon, or lights the front of the house.
func guestMaySwitch(areas []smartArea, bindings map[string]string, id string, linked bool) bool {
	player := strings.HasPrefix(id, "media_player.")
	exterior := bindings["christmas:front"] == id && bindings["christmas:enabled"] != "0" &&
		(strings.HasPrefix(id, "light.") || strings.HasPrefix(id, "switch."))
	for _, area := range areas {
		for _, e := range area.Entities {
			works := e.State == "on" || e.State == "off" || player && (e.State == "idle" || e.State == "playing" || e.State == "paused")
			if e.ID == id && works && (linked || area.ID != "" || bindings["room:"+id] != "" || exterior) {
				return true
			}
		}
	}
	return false
}
