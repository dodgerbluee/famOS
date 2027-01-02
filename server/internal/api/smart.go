package api

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sync"
	"time"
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
	flights flightCache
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
