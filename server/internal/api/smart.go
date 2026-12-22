package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
)

// The template is fixed server-side. Return only room controls and selected
// readings, never HA's full state or an arbitrary user-supplied template.
const areaTemplate = `[
{%- set local_appliances = integration_entities('localthings') -%}
{%- set wall = integration_entities('tesla_wall_connector') -%}
{%- set cars = (integration_entities('tesla_fleet') | list) + (integration_entities('tesla_custom') | list) + (integration_entities('tesla') | list) -%}
{%- for area in (areas() | list) + [''] -%}
{"id":{{ area | to_json }},"name":{{ (area_name(area) if area else "Unassigned") | to_json }},"entities":[
{%- set ns = namespace(comma=false) -%}
{%- set candidates = area_entities(area) if area else ((states.light | list + states.switch | list + states.fan | list + states.sensor | list + states.binary_sensor | list + states.device_tracker | list + states.camera | list + states.media_player | list + states.number | list) | map(attribute='entity_id') | list) -%}
{%- for e in candidates if area or not area_id(e) -%}
{%- set domain = e.split('.')[0] -%}
{%- set kind = state_attr(e,'device_class') -%}
{%- set label = state_attr(e,'friendly_name') or e -%}
{%- set text = (e ~ ' ' ~ label) | lower | replace('_',' ') -%}
{%- set laundry = '' -%}
{%- if domain in ['sensor','binary_sensor'] and (e in local_appliances or 'washer' in text or 'dryer' in text) -%}
{%- set words = (text ~ ' ' ~ (device_attr(e, 'name') or '' if e in local_appliances else '')) | lower | replace('_',' ') | replace('.',' ') | replace('-',' ') -%}
{%- if words | regex_search('machine state|job state|cycle active|running|progress|completion time|completion minutes|estimated finish|finish time|time remaining|remaining time|remaining minutes') -%}
{%- set laundry = 'washer' if 'washer' in words.split() else 'dryer' if 'dryer' in words.split() else '' -%}
{%- endif -%}
{%- endif -%}
{%- set connector = domain in ['sensor','binary_sensor'] and (e in wall or 'wall connector' in text) and (kind == 'energy' or 'energy' in text or 'status' in text or 'vehicle connected' in text) -%}
{%- set tracker = domain == 'device_tracker' -%}
{%- set tesla = tracker and (e in cars or 'tesla' in text or 'model y' in text) -%}
{%- set volume = domain == 'number' and 'volume' in text and state_attr(e,'min') == 0 and state_attr(e,'max') == 100 -%}
{%- if (laundry or volume or connector or tracker or domain in ['light','switch','fan','camera','media_player'] or (domain == 'sensor' and kind in ['temperature','humidity'])) and not is_hidden_entity(e) -%}
{% if ns.comma %},{% endif %}{% set ns.comma = true %}
{{ dict(id=e,name=label,device=(device_id(e) or '' if domain in ['number','switch','media_player','light'] else ''),volume=(state_attr(e,'volume_level') if domain=='media_player' else none),state=(('home' if is_state(e,'home') else 'away') if tracker else states(e)),kind=('tesla_tracker' if tesla else 'wall_connector' if connector else laundry or kind or ''),unit=state_attr(e,'unit_of_measurement') or '') | to_json }}
{%- endif -%}
{%- endfor -%}
]}{% if not loop.last %},{% endif %}
{%- endfor -%}
]`

type smartConnection struct {
	URL   string `json:"url"`
	Token string `json:"token"`
}
type smartArea struct {
	ID       string        `json:"id"`
	Name     string        `json:"name"`
	Entities []smartEntity `json:"entities"`
}
type smartEntity struct {
	Device       string   `json:"device,omitempty"`
	Volume       *float64 `json:"volume,omitempty"`
	VolumeSource string   `json:"volumeSource,omitempty"`

	ID    string `json:"id"`
	Name  string `json:"name"`
	State string `json:"state"`
	Kind  string `json:"kind"`
	Unit  string `json:"unit"`
}

var smartClient = &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var controlID = regexp.MustCompile("^(light|switch|fan|media_player)\\.[a-z0-9_]+$")

func (c smartConnection) post(ctx context.Context, path string, body any, out any) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, "POST", c.URL+"/api/"+path, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := smartClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return errors.New("Home Assistant request failed")
	}
	if out == nil {
		_, err = io.Copy(io.Discard, io.LimitReader(resp.Body, 1<<20))
		return err
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 4<<20)).Decode(out)
}

func smartRevision(mode, bindings, endpoint string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(mode+"\x00"+bindings+"\x00"+endpoint)))
}

// A short-lived snapshot shares discovery across wall displays. Serialize
// discovery per household, never across households or across service calls.
type areaCache struct {
	streams sync.Map
	sync.Mutex
	expires    time.Time
	areas      []smartArea
	connection smartConnection
}

func (cache *areaCache) snapshot(ctx context.Context, c smartConnection) ([]smartArea, error) {
	cache.Lock()
	defer cache.Unlock()
	if cache.connection == c && time.Now().Before(cache.expires) {
		return cache.areas, nil
	}
	var result []smartArea
	if err := c.post(ctx, "template", map[string]string{"template": areaTemplate}, &result); err != nil || result == nil {
		return nil, errors.New("could not load areas")
	}
	matchVolumeSources(result)
	cache.connection = c
	cache.areas = result
	cache.expires = time.Now().Add(4 * time.Second)
	return result, nil
}

func smartRoutes(database *db.DB) func(chi.Router) {
	var caches sync.Map
	return func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				u := auth.UserFromContext(r.Context())
				w.Header().Set("Cache-Control", "no-store")
				admin := u != nil && u.Role == "admin" && u.SessionType == "user"
				kiosk := u != nil && u.Role == "kiosk" && u.SessionType == "kiosk"
				if (!admin && !kiosk) || u.FamilyID == "" {
					writeError(w, 403, "Smart access denied")
					return
				}
				if kiosk {
					switch r.Method + " " + r.URL.Path {
					case "GET /api/smart/camera", "GET /api/smart/access", "GET /api/smart/dashboard", "GET /api/smart/areas", "POST /api/smart/control", "POST /api/smart/volume":
					default:
						writeError(w, 403, "Admin login required")
						return
					}
				}
				if r.Method != "GET" && r.Method != "DELETE" && !strings.HasPrefix(r.Header.Get("Content-Type"), "application/json") {
					writeError(w, 415, "JSON required")
					return
				}
				r.Body = http.MaxBytesReader(w, r.Body, 10<<20)
				next.ServeHTTP(w, r)
			})
		})
		handle := func(w http.ResponseWriter, r *http.Request) {
			user := auth.UserFromContext(r.Context())
			family := user.FamilyID
			kiosk := user.Role == "kiosk"
			var mode, rawBindings string
			var c smartConnection
			err := database.QueryRowContext(r.Context(), "SELECT base_url, token, kiosk_mode, bindings FROM smart_home WHERE family_id=?", family).Scan(&c.URL, &c.Token, &mode, &rawBindings)
			fail := func() { writeError(w, 500, "Could not access Smart settings") }
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				fail()
				return
			}
			if errors.Is(err, sql.ErrNoRows) {
				mode = "control"
				rawBindings = "{}"
			}
			if r.Method == "GET" && r.URL.Path == "/api/smart/access" {
				writeJSON(w, 200, map[string]string{"mode": mode, "revision": smartRevision(mode, rawBindings, c.URL)})
				return
			}
			if kiosk && (mode != "control" && (mode != "view" || r.Method != "GET")) {
				writeError(w, 403, "Smart access restricted")
				return
			}
			var bindings map[string]string
			if json.Unmarshal([]byte(rawBindings), &bindings) != nil {
				fail()
				return
			}
			cached, _ := caches.LoadOrStore(family, &areaCache{})
			cache := cached.(*areaCache)
			save := func(query string, args ...any) {
				if _, err := database.ExecContext(r.Context(), query, args...); err != nil {
					fail()
					return
				}
				caches.Delete(family)
				writeJSON(w, 200, map[string]bool{"ok": true})
			}
			switch r.Method + " " + r.URL.Path {
			case "GET /api/smart/camera":
				c.camera(w, r, bindings, kiosk, &cache.streams)
			case "PUT /api/smart/access":
				var req struct{ Mode string }
				if readJSON(r, &req) != nil || (req.Mode != "admin" && req.Mode != "view" && req.Mode != "control") {
					writeError(w, 400, "Invalid kiosk access")
					return
				}
				save("INSERT INTO smart_home(family_id,kiosk_mode) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET kiosk_mode=excluded.kiosk_mode", family, req.Mode)
			case "GET /api/smart/settings", "GET /api/smart/dashboard":
				var profile string
				err = database.QueryRowContext(r.Context(), "SELECT profile FROM smart_home WHERE family_id=?", family).Scan(&profile)
				if errors.Is(err, sql.ErrNoRows) {
					profile = "null"
				} else if err != nil {
					fail()
					return
				}
				endpoint := c.URL
				if kiosk {
					endpoint = ""
					for key := range bindings {
						if strings.HasPrefix(key, "marker:") {
							if _, ok := readMarker(bindings, key, true); !ok {
								delete(bindings, key)
							}
						}
					}
				}
				writeJSON(w, 200, map[string]any{"url": endpoint, "connected": c.Token != "", "mode": mode, "profile": json.RawMessage(profile), "bindings": bindings})
			case "PUT /api/smart/profile":
				var raw json.RawMessage
				var profile struct {
					Version int
					Rooms   []string
					Views   []json.RawMessage
				}
				if readJSON(r, &raw) != nil || json.Unmarshal(raw, &profile) != nil || profile.Version != 1 || len(profile.Rooms) == 0 || len(profile.Views) == 0 {
					writeError(w, 400, "Choose a valid Smart home file")
					return
				}
				save("INSERT INTO smart_home(family_id,profile) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET profile=excluded.profile", family, string(raw))
			case "PUT /api/smart/marker":
				// Update one marker without replacing another admin's device permissions.
				var change struct {
					Key   string
					Value *string
				}
				if readJSON(r, &change) != nil || !markerKey.MatchString(change.Key) {
					writeError(w, 400, "Invalid icon")
					return
				}
				if change.Value != nil {
					var marker smartMarker
					if len(*change.Value) > 4096 || json.Unmarshal([]byte(*change.Value), &marker) != nil || !marker.valid() {
						writeError(w, 400, "Invalid icon source")
						return
					}
					if marker.Kind != "sound" {
						areas, err := cache.snapshot(r.Context(), c)
						if err != nil {
							writeError(w, 502, "Could not check camera assignment")
							return
						}
						if !marker.cameraInRoom(areas, bindings) {
							writeError(w, 400, "Assign this camera to the room first")
							return
						}
					}
				}
				patch, _ := json.Marshal(map[string]*string{change.Key: change.Value})
				var updated string
				if err := database.QueryRowContext(r.Context(), "UPDATE smart_home SET bindings=json_patch(bindings,?) WHERE family_id=? RETURNING bindings", string(patch), family).Scan(&updated); err != nil {
					fail()
					return
				}
				writeJSON(w, 200, json.RawMessage(updated))
			case "PUT /api/smart/bindings":
				var binding map[string]string
				if readJSON(r, &binding) != nil || binding == nil {
					writeError(w, 400, "Invalid mappings")
					return
				}
				b, _ := json.Marshal(binding)
				save("INSERT INTO smart_home(family_id,bindings) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET bindings=excluded.bindings", family, string(b))
			case "DELETE /api/smart/connection":
				save("UPDATE smart_home SET base_url='',token='',bindings='{}' WHERE family_id=?", family)
			case "PUT /api/smart/connection", "GET /api/smart/areas":
				if r.Method == "PUT" {
					var next smartConnection
					if readJSON(r, &next) != nil {
						writeError(w, 400, "Invalid connection")
						return
					}
					next.URL = strings.TrimRight(strings.TrimSpace(next.URL), "/")
					next.Token = strings.TrimSpace(next.Token)
					u, err := url.Parse(next.URL)
					if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (u.Scheme != "http" && u.Scheme != "https") || next.Token == "" {
						writeError(w, 400, "Enter the Home Assistant base URL and access token")
						return
					}
					c = next
				}
				if c.Token == "" {
					writeError(w, 409, "Connect Home Assistant first")
					return
				}
				if r.Method == "PUT" {
					cache = &areaCache{}
				}
				areas, loadErr := cache.snapshot(r.Context(), c)
				if loadErr != nil {
					writeError(w, 502, "Could not read Home Assistant areas. Check the server URL, token and template access.")
					return
				}
				if r.Method == "PUT" {
					save("INSERT INTO smart_home(family_id,base_url,token) VALUES(?,?,?) ON CONFLICT(family_id) DO UPDATE SET base_url=excluded.base_url,token=excluded.token,bindings=CASE WHEN base_url=excluded.base_url THEN bindings ELSE '{}' END", family, c.URL, c.Token)
					return
				}
				if kiosk {
					sharedVolumes := map[string]bool{}
					for key := range bindings {
						if m, ok := readMarker(bindings, key, true); ok && m.Kind == "sound" && bindings["hide:"+m.Sound] != "1" {
							sharedVolumes[m.volumeID(areas)] = true
						}
					}
					visible := make([]smartArea, len(areas))
					for i, a := range areas {
						visible[i] = a
						visible[i].Entities = a.Entities[:0:0]
						for _, e := range a.Entities {
							// Only the chosen vehicle (or automatic Tesla candidates) belongs on shared screens.
							if strings.HasPrefix(e.ID, "device_tracker.") {
								chosen := bindings["tesla:tracker"]
								if (chosen != "" && chosen != e.ID) || (chosen == "" && e.Kind != "tesla_tracker") {
									continue
								}
							}
							if strings.HasPrefix(e.ID, "number.") && !sharedVolumes[e.ID] {
								continue
							}
							if strings.HasPrefix(e.ID, "camera.") || (strings.HasPrefix(e.ID, "media_player.") && !linkedSound(bindings, e.ID, true)) {
								continue
							}
							if bindings["hide:"+e.ID] != "1" {
								visible[i].Entities = append(visible[i].Entities, e)
							}
						}
					}
					areas = visible
				}
				writeJSON(w, 200, areas)
			case "POST /api/smart/volume":
				var cmd struct {
					Key     string
					Percent *int
					ID      string
				}
				if readJSON(r, &cmd) != nil || cmd.Percent == nil || *cmd.Percent < 0 || *cmd.Percent > 100 {
					writeError(w, 400, "Invalid volume")
					return
				}
				m, ok := readMarker(bindings, cmd.Key, kiosk)
				if !ok || m.Kind != "sound" || !m.valid() || m.Sound == "" || c.Token == "" {
					writeError(w, 403, "Sound control unavailable")
					return
				}
				areas, err := cache.snapshot(r.Context(), c)
				if err != nil {
					writeError(w, 502, "Cannot check volume")
					return
				}
				id := m.volumeID(areas)
				if id == "" || id != cmd.ID || bindings["hide:"+id] == "1" || bindings["hide:"+m.Sound] == "1" || kiosk && (bindings["admin:"+id] == "1" || bindings["admin:"+m.Sound] == "1") {
					writeError(w, 403, "Volume unavailable")
					return
				}
				path := "services/number/set_value"
				payload := map[string]any{"entity_id": id, "value": *cmd.Percent}
				if strings.HasPrefix(id, "media_player.") {
					path = "services/media_player/volume_set"
					payload = map[string]any{"entity_id": id, "volume_level": float64(*cmd.Percent) / 100}
				}
				if err := c.post(r.Context(), path, payload, nil); err != nil {
					writeError(w, 502, "Home Assistant could not set volume")
					return
				}
				caches.Delete(family)
				writeJSON(w, 200, map[string]bool{"ok": true})
			case "POST /api/smart/control":
				var cmd struct {
					ID string
					On *bool
				}
				if readJSON(r, &cmd) != nil || cmd.On == nil || !controlID.MatchString(cmd.ID) || c.Token == "" {
					writeError(w, 400, "Invalid device command")
					return
				}
				player := strings.HasPrefix(cmd.ID, "media_player.")
				linked := linkedSound(bindings, cmd.ID, kiosk)
				if (player && !linked) || bindings["hide:"+cmd.ID] == "1" || (kiosk && bindings["admin:"+cmd.ID] == "1") {
					writeError(w, 403, "Device access denied")
					return
				}
				if kiosk {
					areas, err := cache.snapshot(r.Context(), c)
					if err != nil {
						writeError(w, 502, "Could not verify device")
						return
					}
					found := false
					for _, a := range areas {
						for _, e := range a.Entities {
							exterior := bindings["christmas:front"] == e.ID && bindings["christmas:enabled"] != "0" &&
								(strings.HasPrefix(e.ID, "light.") || strings.HasPrefix(e.ID, "switch."))
							if e.ID == cmd.ID && (e.State == "on" || e.State == "off" || player && (e.State == "idle" || e.State == "playing" || e.State == "paused")) && (linked || a.ID != "" || bindings["room:"+e.ID] != "" || exterior) {
								found = true
							}
						}
					}
					if !found {
						writeError(w, 403, "Device not available")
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
				if err := c.post(r.Context(), "services/"+domain+"/"+action, map[string]string{"entity_id": cmd.ID}, nil); err != nil {
					writeError(w, 502, "Home Assistant could not update the device")
					return
				}
				caches.Delete(family)
				writeJSON(w, 200, map[string]bool{"ok": true})
			}
		}
		r.Get("/camera", handle)
		r.Get("/access", handle)
		r.Put("/access", handle)
		r.Get("/dashboard", handle)
		r.Get("/settings", handle)
		r.Put("/profile", handle)
		r.Put("/marker", handle)
		r.Put("/bindings", handle)
		r.Put("/connection", handle)
		r.Delete("/connection", handle)
		r.Get("/areas", handle)
		r.Post("/volume", handle)
		r.Post("/control", handle)
	}
}
