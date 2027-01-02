package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// flightsTemplate finds the "Current in area" sensor of the FlightRadar24
// integration. The flights are read separately, as Home Assistant limits how
// much text a template may return. Its own clock says how old they are.
const flightsTemplate = `{%- set found = integration_entities('flightradar24') | select('search', '^sensor[.].*in_area(_[0-9]+)?$') | sort | list -%}
{%- if found -%}
{%- set s = states[found[0]] -%}
{"id":{{ found[0] | to_json }},"age":{{ (now() - s.last_updated).total_seconds() if s else 0 }},"lat":{{ state_attr('zone.home','latitude') | to_json }},"lon":{{ state_attr('zone.home','longitude') | to_json }}}
{%- else -%}{"id":""}{%- endif -%}`

const (
	// Wall screens share one reading. The integration itself asks every 10 seconds at most.
	flightsFreshFor    = 8 * time.Second
	earthRadiusKm      = 6371.0
	defaultFlightRange = 50.0
)

var flightSensorID = regexp.MustCompile(`^sensor\.[a-z0-9_]+$`)

// flightSky is what a screen needs to draw the sky. Places are a distance and a
// direction from home, so a wall screen is not told where home is.
type flightSky struct {
	// Status is "ok", "missing" (no such integration) or "unavailable".
	Status  string   `json:"status"`
	RangeKm float64  `json:"rangeKm"`
	Age     float64  `json:"age"`
	Flights []flight `json:"flights"`
	// Recent ones have left. They are remembered by WatchFlights.
	Recent []recentFlight `json:"recent"`
}

type flight struct {
	ID           string       `json:"id"`
	Number       string       `json:"number"`
	Callsign     string       `json:"callsign"`
	Airline      string       `json:"airline"`
	Model        string       `json:"model"`
	Registration string       `json:"registration"`
	Photo        string       `json:"photo"`
	Helicopter   bool         `json:"helicopter"`
	X            float64      `json:"x"` // km east of home
	Y            float64      `json:"y"` // km north of home
	Trail        [][2]float64 `json:"trail"`
	AltitudeFt   *float64     `json:"altitudeFt"`
	SpeedKt      *float64     `json:"speedKt"`
	Heading      *float64     `json:"heading"`
	ClimbFpm     *float64     `json:"climbFpm"`
	OnGround     bool         `json:"onGround"`
	From         *flightPlace `json:"from"`
	To           *flightPlace `json:"to"`
	Departed     int64        `json:"departed"` // Unix seconds, 0 when unknown
	Arrives      int64        `json:"arrives"`
	// Progress along the route from 0 to 1, and its length.
	Progress *float64 `json:"progress"`
	RouteKm  float64  `json:"routeKm"`
}

type flightPlace struct {
	Code      string   `json:"code"`
	Name      string   `json:"name"`
	City      string   `json:"city"`
	Country   string   `json:"country"`
	UTCOffset *float64 `json:"utcOffset"` // seconds
	X         *float64 `json:"x"`         // km from home, only for airports close enough to draw
	Y         *float64 `json:"y"`
}

type flightCache struct {
	sync.Mutex
	connection smartConnection
	readAt     time.Time
	sky        *flightSky
}

func (cache *flightCache) snapshot(ctx context.Context, c smartConnection) (flightSky, error) {
	cache.Lock()
	defer cache.Unlock()
	if cache.sky == nil || cache.connection != c || time.Since(cache.readAt) > flightsFreshFor {
		sky, err := c.flights(ctx)
		if err != nil {
			return flightSky{}, err
		}
		cache.connection, cache.readAt, cache.sky = c, time.Now(), &sky
	}
	sky := *cache.sky
	sky.Age += time.Since(cache.readAt).Seconds()
	return sky, nil
}

func (h *smartAPI) flights(q *smartRequest) {
	if q.conn.Token == "" {
		q.fail(http.StatusConflict, "Connect Home Assistant first")
		return
	}
	sky, err := q.cache.flights.snapshot(q.r.Context(), q.conn)
	if err != nil {
		q.fail(http.StatusBadGateway, "Could not read flights from Home Assistant")
		return
	}
	if sky.Recent, err = recentFlights(q.r.Context(), h.db, q.family, sky.Flights); err != nil {
		q.broken()
		return
	}
	writeJSON(q.w, http.StatusOK, sky)
}

func (c smartConnection) flights(ctx context.Context) (flightSky, error) {
	empty := flightSky{Status: "missing", RangeKm: defaultFlightRange, Flights: []flight{}}
	var sensor struct {
		ID       string
		Age      float64
		Lat, Lon *float64
	}
	if err := c.post(ctx, "template", map[string]string{"template": flightsTemplate}, &sensor); err != nil {
		return empty, err
	}
	if sensor.ID == "" {
		return empty, nil
	}
	if !flightSensorID.MatchString(sensor.ID) {
		return empty, errors.New("unexpected sensor name")
	}
	var state struct {
		State      string
		Attributes struct {
			Flights             []haFlight
			Bounds              any
			Latitude, Longitude haNumber
		}
	}
	if err := c.get(ctx, "states/"+sensor.ID, &state); err != nil {
		return empty, err
	}
	home := point{state.Attributes.Latitude.value, state.Attributes.Longitude.value}
	if !home.known() {
		home = point{sensor.Lat, sensor.Lon}
	}
	if state.State == "unavailable" || state.State == "unknown" || !home.known() {
		empty.Status = "unavailable"
		return empty, nil
	}
	sky := flightSky{Status: "ok", RangeKm: flightRange(home, state.Attributes.Bounds), Age: math.Max(0, sensor.Age), Flights: []flight{}}
	for _, raw := range state.Attributes.Flights {
		if f, ok := raw.seenFrom(home, sky.RangeKm); ok {
			sky.Flights = append(sky.Flights, f)
		}
	}
	sort.SliceStable(sky.Flights, func(i, j int) bool {
		a, b := sky.Flights[i], sky.Flights[j]
		return math.Hypot(a.X, a.Y) < math.Hypot(b.X, b.Y)
	})
	return sky, nil
}

func (c smartConnection) get(ctx context.Context, path string, out any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.URL+"/api/"+path, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+c.Token)
	resp, err := smartClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("Home Assistant request failed")
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(out)
}

// haNumber reads a number, a number in quotes, or nothing. FlightRadar24 fills
// in details as it learns them, and "N/A" must not lose the other flights.
type haNumber struct{ value *float64 }

func (n *haNumber) UnmarshalJSON(raw []byte) error {
	n.value = nil
	v, err := strconv.ParseFloat(strings.Trim(string(raw), `" `), 64)
	if err == nil && !math.IsNaN(v) && !math.IsInf(v, 0) {
		n.value = &v
	}
	return nil
}

func (n haNumber) unix() int64 {
	if n.value == nil || *n.value < 0 {
		return 0
	}
	return int64(*n.value)
}

// haText reads text, and takes anything else as unknown.
type haText string

func (t *haText) UnmarshalJSON(raw []byte) error {
	var s string
	if json.Unmarshal(raw, &s) != nil || s == "N/A" {
		s = ""
	}
	*t = haText(strings.TrimSpace(s))
	return nil
}

type haFlight struct {
	ID           haText       `json:"id"`
	Number       haText       `json:"flight_number"`
	Callsign     haText       `json:"callsign"`
	Airline      haText       `json:"airline"`
	AirlineShort haText       `json:"airline_short"`
	Model        haText       `json:"aircraft_model"`
	ModelCode    haText       `json:"aircraft_code"`
	Registration haText       `json:"aircraft_registration"`
	Category     haText       `json:"aircraft_category"`
	PhotoLarge   haText       `json:"aircraft_photo_large"`
	PhotoMedium  haText       `json:"aircraft_photo_medium"`
	PhotoSmall   haText       `json:"aircraft_photo_small"`
	Latitude     haNumber     `json:"latitude"`
	Longitude    haNumber     `json:"longitude"`
	Coordinates  [][]haNumber `json:"coordinates"`
	Altitude     haNumber     `json:"altitude"`
	Speed        haNumber     `json:"ground_speed"`
	Heading      haNumber     `json:"heading"`
	Climb        haNumber     `json:"vertical_speed"`
	OnGround     haNumber     `json:"on_ground"`

	FromName    haText   `json:"airport_origin_name"`
	FromCode    haText   `json:"airport_origin_code_iata"`
	FromICAO    haText   `json:"airport_origin_code_icao"`
	FromCity    haText   `json:"airport_origin_city"`
	FromCountry haText   `json:"airport_origin_country_name"`
	FromOffset  haNumber `json:"airport_origin_timezone_offset"`
	FromLat     haNumber `json:"airport_origin_latitude"`
	FromLon     haNumber `json:"airport_origin_longitude"`
	ToName      haText   `json:"airport_destination_name"`
	ToCode      haText   `json:"airport_destination_code_iata"`
	ToICAO      haText   `json:"airport_destination_code_icao"`
	ToCity      haText   `json:"airport_destination_city"`
	ToCountry   haText   `json:"airport_destination_country_name"`
	ToOffset    haNumber `json:"airport_destination_timezone_offset"`
	ToLat       haNumber `json:"airport_destination_latitude"`
	ToLon       haNumber `json:"airport_destination_longitude"`

	RealDeparture      haNumber `json:"time_real_departure"`
	EstimatedArrival   haNumber `json:"time_estimated_arrival"`
	ScheduledArrival   haNumber `json:"time_scheduled_arrival"`
	ScheduledDeparture haNumber `json:"time_scheduled_departure"`
}

func (r haFlight) seenFrom(home point, rangeKm float64) (flight, bool) {
	at := point{r.Latitude.value, r.Longitude.value}
	if !at.known() || r.ID == "" {
		return flight{}, false
	}
	x, y := home.offset(at)
	f := flight{
		ID: string(r.ID), Number: string(r.Number), Callsign: string(r.Callsign), Airline: first(r.AirlineShort, r.Airline),
		Model: first(r.Model, r.ModelCode), Registration: string(r.Registration), Photo: firstPhoto(r.PhotoLarge, r.PhotoMedium, r.PhotoSmall),
		Helicopter: strings.EqualFold(string(r.Category), "helicopter"), X: x, Y: y, Trail: [][2]float64{},
		AltitudeFt: r.Altitude.value, SpeedKt: r.Speed.value, Heading: r.Heading.value, ClimbFpm: r.Climb.value,
		OnGround: r.OnGround.value != nil && *r.OnGround.value == 1,
		From:     place(home, rangeKm, first(r.FromCode, r.FromICAO), r.FromName, r.FromCity, r.FromCountry, r.FromOffset, r.FromLat, r.FromLon),
		To:       place(home, rangeKm, first(r.ToCode, r.ToICAO), r.ToName, r.ToCity, r.ToCountry, r.ToOffset, r.ToLat, r.ToLon),
		Departed: r.RealDeparture.unix(), Arrives: r.EstimatedArrival.unix(),
	}
	if f.Departed == 0 {
		f.Departed = r.ScheduledDeparture.unix()
	}
	if f.Arrives == 0 {
		f.Arrives = r.ScheduledArrival.unix()
	}
	for _, pair := range r.Coordinates {
		// The path may start at an airport on the other side of the world.
		if len(pair) < 2 {
			continue
		}
		if p := (point{pair[0].value, pair[1].value}); p.known() {
			if x, y := home.offset(p); math.Hypot(x, y) < 3*rangeKm {
				f.Trail = append(f.Trail, [2]float64{x, y})
			}
		}
	}
	from, to := point{r.FromLat.value, r.FromLon.value}, point{r.ToLat.value, r.ToLon.value}
	if from.known() && to.known() {
		f.RouteKm = round(from.distance(to))
		if flown, left := from.distance(at), at.distance(to); flown+left > 1 {
			progress := flown / (flown + left)
			f.Progress = &progress
		}
	}
	return f, true
}

func place(home point, rangeKm float64, code string, name, city, country haText, offset, lat, lon haNumber) *flightPlace {
	if code == "" && name == "" && city == "" {
		return nil
	}
	p := &flightPlace{Code: code, Name: string(name), City: string(city), Country: string(country), UTCOffset: offset.value}
	if at := (point{lat.value, lon.value}); at.known() {
		if x, y := home.offset(at); math.Hypot(x, y) <= rangeKm {
			p.X, p.Y = &x, &y
		}
	}
	return p
}

func first(values ...haText) string {
	for _, value := range values {
		if value != "" {
			return string(value)
		}
	}
	return ""
}

func firstPhoto(urls ...haText) string {
	for _, url := range urls {
		if strings.HasPrefix(string(url), "https://") {
			return string(url)
		}
	}
	return ""
}

// flightRange is how far the watched area reaches, from its "north,south,west,east" edges.
func flightRange(home point, bounds any) float64 {
	text, _ := bounds.(string)
	edges := strings.Split(text, ",")
	if len(edges) != 4 {
		return defaultFlightRange
	}
	north, err := strconv.ParseFloat(strings.TrimSpace(edges[0]), 64)
	km := math.Abs(north-*home.lat) * math.Pi / 180 * earthRadiusKm
	if err != nil || math.IsNaN(km) || km < 1 || km > 2000 {
		return defaultFlightRange
	}
	return round(km)
}

type point struct{ lat, lon *float64 }

func (p point) known() bool {
	return p.lat != nil && p.lon != nil && (*p.lat != 0 || *p.lon != 0) && math.Abs(*p.lat) <= 90 && math.Abs(*p.lon) <= 180
}

func (p point) radians() (lat, lon float64) { return *p.lat * math.Pi / 180, *p.lon * math.Pi / 180 }

// distance is the shortest way over the earth, in km.
func (p point) distance(to point) float64 {
	lat1, lon1 := p.radians()
	lat2, lon2 := to.radians()
	a := math.Pow(math.Sin((lat2-lat1)/2), 2) + math.Cos(lat1)*math.Cos(lat2)*math.Pow(math.Sin((lon2-lon1)/2), 2)
	return 2 * earthRadiusKm * math.Asin(math.Min(1, math.Sqrt(a)))
}

// offset is how many km east and north of p someone would see it.
func (p point) offset(to point) (x, y float64) {
	lat1, lon1 := p.radians()
	lat2, lon2 := to.radians()
	bearing := math.Atan2(math.Sin(lon2-lon1)*math.Cos(lat2), math.Cos(lat1)*math.Sin(lat2)-math.Sin(lat1)*math.Cos(lat2)*math.Cos(lon2-lon1))
	km := p.distance(to)
	return round(km * math.Sin(bearing)), round(km * math.Cos(bearing))
}

func round(km float64) float64 { return math.Round(km*100) / 100 }
