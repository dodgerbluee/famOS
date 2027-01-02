package api

import (
	"context"
	"encoding/json"
	"math"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

const (
	// An airliner needs minutes to cross the area, so this misses few.
	flightWatchEvery = 30 * time.Second
	// The page shows some of these, as the newest may still be overhead.
	flightsKept  = 50
	flightsShown = 5
	// Older news than this is FlightRadar24 hanging, not aircraft overhead.
	flightNewsTooOld = 180.0
)

// recentFlight is one that was overhead earlier.
type recentFlight struct {
	flight
	SeenAt    int64   `json:"seenAt"` // Unix seconds
	ClosestKm float64 `json:"closestKm"`
}

// WatchFlights remembers what flies over, also while nobody looks at the page.
func WatchFlights(ctx context.Context, database *db.DB) {
	ticker := time.NewTicker(flightWatchEvery)
	defer ticker.Stop()
	failing := false
	for {
		err := recordFlights(ctx, database, time.Now())
		if ctx.Err() != nil {
			return
		}
		// Once for each outage, as this runs all day.
		if err != nil && !failing {
			logs.Warnf("could not look for flights: %v", err)
		}
		failing = err != nil
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func recordFlights(ctx context.Context, database *db.DB, now time.Time) error {
	homes := map[string]smartConnection{}
	rows, err := database.QueryContext(ctx, "SELECT family_id, base_url, token FROM smart_home WHERE base_url != '' AND token != ''")
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var family string
		var conn smartConnection
		if err := rows.Scan(&family, &conn.URL, database.Secret(&conn.Token)); err != nil {
			return err
		}
		homes[family] = conn
	}
	if err := rows.Err(); err != nil {
		return err
	}
	rows.Close()
	var failed error
	for family, conn := range homes {
		sky, err := conn.flights(ctx)
		if err == nil && sky.Age <= flightNewsTooOld {
			err = rememberFlights(ctx, database, family, sky.Flights, now)
		}
		if err != nil {
			failed = err
		}
	}
	return failed
}

func rememberFlights(ctx context.Context, database *db.DB, family string, flights []flight, now time.Time) error {
	added := false
	for _, f := range flights {
		if f.OnGround {
			continue
		}
		f.Trail = [][2]float64{}
		data, err := json.Marshal(f)
		if err != nil {
			return err
		}
		// The newest details are the fullest: they come in while it is overhead.
		if _, err := database.ExecContext(ctx, `INSERT INTO recent_flights(family_id, flight_id, seen_at, closest_km, data) VALUES(?,?,?,?,?)
			ON CONFLICT(family_id, flight_id) DO UPDATE SET seen_at=excluded.seen_at, closest_km=MIN(closest_km, excluded.closest_km), data=excluded.data`,
			family, f.ID, now.Unix(), math.Hypot(f.X, f.Y), string(data)); err != nil {
			return err
		}
		added = true
	}
	if !added {
		return nil
	}
	_, err := database.ExecContext(ctx, `DELETE FROM recent_flights WHERE family_id=? AND flight_id NOT IN
		(SELECT flight_id FROM recent_flights WHERE family_id=? ORDER BY seen_at DESC LIMIT ?)`, family, family, flightsKept)
	return err
}

// recentFlights are the last ones that are no longer overhead, newest first.
func recentFlights(ctx context.Context, database *db.DB, family string, overhead []flight) ([]recentFlight, error) {
	now := map[string]bool{}
	for _, f := range overhead {
		now[f.ID] = true
	}
	rows, err := database.QueryContext(ctx, "SELECT flight_id, seen_at, closest_km, data FROM recent_flights WHERE family_id=? ORDER BY seen_at DESC, closest_km", family)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	recent := []recentFlight{}
	for len(recent) < flightsShown && rows.Next() {
		var id, data string
		var f recentFlight
		if err := rows.Scan(&id, &f.SeenAt, &f.ClosestKm, &data); err != nil {
			return nil, err
		}
		if now[id] || json.Unmarshal([]byte(data), &f.flight) != nil {
			continue
		}
		recent = append(recent, f)
	}
	return recent, rows.Err()
}
