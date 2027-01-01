package background

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/ai"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/service"
)

func TestSchedulerDoesItsFirstRoundAndStops(t *testing.T) {
	feed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:a\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260310T150000Z\r\nSUMMARY:Dentist\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	}))
	defer feed.Close()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`INSERT INTO calendar_sources (id, name, type, url, color, active) VALUES ('s', 'Family', 'ics_url', ?, '#fff', 1)`, feed.URL); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var sent []string
	heard := func(want string) bool {
		mu.Lock()
		defer mu.Unlock()
		return slices.Contains(sent, want)
	}
	cfg := &config.Config{Timezone: "UTC", OllamaURL: "http://127.0.0.1:1"}
	batch := service.NewBatchService(database)
	scheduler := NewScheduler(service.NewCalendarService(database, time.UTC), service.NewWeatherService(database, 0, 0, "UTC"), service.NewSandersCashService(database),
		ai.NewEngine(cfg, database), batch, nil, nil, nil, database, func(kind string, _ any) {
			mu.Lock()
			sent = append(sent, kind)
			mu.Unlock()
		}, "UTC")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	scheduler.Start(ctx)
	for deadline := time.Now().Add(10 * time.Second); !heard("calendar_synced") || !heard("batch_run_complete"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("heard only %v", sent)
		}
	}
	var events int
	database.QueryRow(`SELECT COUNT(*) FROM calendar_events`).Scan(&events)
	if events != 1 {
		t.Fatalf("%d events after the first round, want 1", events)
	}
	// No AI is running here, so the briefing must be recorded as failed, not lost.
	runs, err := batch.ListRuns(5)
	if err != nil || len(runs) != 1 || runs[0].Status != "error" || runs[0].ErrorMessage == "" {
		t.Fatalf("briefing runs %+v, %v", runs, err)
	}
}
