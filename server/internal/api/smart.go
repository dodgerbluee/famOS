package api

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
)

// The template is fixed server-side. Return only room controls and climate
// readings, never HA's full state or an arbitrary user-supplied template.
const areaTemplate = `[
{%- for area in areas() -%}
{"id":{{ area | to_json }},"name":{{ area_name(area) | to_json }},"entities":[
{%- set ns = namespace(comma=false) -%}
{%- for e in area_entities(area) -%}
{%- set domain = e.split('.')[0] -%}
{%- set kind = state_attr(e,'device_class') -%}
{%- if (domain in ['light','switch','fan'] or (domain == 'sensor' and kind in ['temperature','humidity'])) and not is_hidden_entity(e) -%}
{% if ns.comma %},{% endif %}{% set ns.comma = true %}
{{ dict(id=e,name=state_attr(e,'friendly_name') or e,state=states(e),kind=kind or '',unit=state_attr(e,'unit_of_measurement') or '') | to_json }}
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
	ID       string `json:"id"`
	Name     string `json:"name"`
	Entities []struct {
		ID    string `json:"id"`
		Name  string `json:"name"`
		State string `json:"state"`
		Kind  string `json:"kind"`
		Unit  string `json:"unit"`
	} `json:"entities"`
}

var smartClient = &http.Client{Timeout: 8 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
var controlID = regexp.MustCompile("^(light|switch|fan)\\.[a-z0-9_]+$")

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

func smartRoutes(database *db.DB) func(chi.Router) {
	return func(r chi.Router) {
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				u := auth.UserFromContext(r.Context())
				w.Header().Set("Cache-Control", "no-store")
				if u == nil || u.Role != "admin" || u.SessionType != "user" || u.FamilyID == "" {
					writeError(w, 403, "Admin login required")
					return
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
			family := auth.UserFromContext(r.Context()).FamilyID
			var c smartConnection
			err := database.QueryRowContext(r.Context(), "SELECT base_url, token FROM smart_home WHERE family_id=?", family).Scan(&c.URL, &c.Token)
			fail := func() { writeError(w, 500, "Could not access Smart settings") }
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				fail()
				return
			}
			save := func(query string, args ...any) {
				if _, err := database.ExecContext(r.Context(), query, args...); err != nil {
					fail()
					return
				}
				writeJSON(w, 200, map[string]bool{"ok": true})
			}
			switch r.Method + " " + r.URL.Path {
			case "GET /api/smart/settings":
				var profile, bindings string
				err = database.QueryRowContext(r.Context(), "SELECT profile, bindings FROM smart_home WHERE family_id=?", family).Scan(&profile, &bindings)
				if errors.Is(err, sql.ErrNoRows) {
					profile = "null"
					bindings = "{}"
				} else if err != nil {
					fail()
					return
				}
				writeJSON(w, 200, map[string]any{"url": c.URL, "profile": json.RawMessage(profile), "bindings": json.RawMessage(bindings)})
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
				save("INSERT INTO smart_home(family_id,profile) VALUES(?,?) ON CONFLICT(family_id) DO UPDATE SET profile=excluded.profile,bindings='{}'", family, string(raw))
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
				var areas []smartArea
				if err := c.post(r.Context(), "template", map[string]string{"template": areaTemplate}, &areas); err != nil || areas == nil {
					writeError(w, 502, "Could not read Home Assistant areas. Check the server URL, token and template access.")
					return
				}
				if r.Method == "PUT" {
					save("INSERT INTO smart_home(family_id,base_url,token) VALUES(?,?,?) ON CONFLICT(family_id) DO UPDATE SET base_url=excluded.base_url,token=excluded.token,bindings=CASE WHEN base_url=excluded.base_url THEN bindings ELSE '{}' END", family, c.URL, c.Token)
					return
				}
				writeJSON(w, 200, areas)
			case "POST /api/smart/control":
				var cmd struct {
					ID string
					On *bool
				}
				if readJSON(r, &cmd) != nil || cmd.On == nil || !controlID.MatchString(cmd.ID) || c.Token == "" {
					writeError(w, 400, "Invalid device command")
					return
				}
				domain, _, _ := strings.Cut(cmd.ID, ".")
				action := "turn_off"
				if *cmd.On {
					action = "turn_on"
				}
				if err := c.post(r.Context(), "services/"+domain+"/"+action, map[string]string{"entity_id": cmd.ID}, nil); err != nil {
					writeError(w, 502, "Home Assistant could not update the device")
					return
				}
				writeJSON(w, 200, map[string]bool{"ok": true})
			}
		}
		r.Get("/settings", handle)
		r.Put("/profile", handle)
		r.Put("/bindings", handle)
		r.Put("/connection", handle)
		r.Delete("/connection", handle)
		r.Get("/areas", handle)
		r.Post("/control", handle)
	}
}
