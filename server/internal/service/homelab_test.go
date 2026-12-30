package service

import (
	"context"
	"errors"
	"testing"
)

func TestAClearedAddressMeansNotSetUp(t *testing.T) {
	_, database, _ := setupCalendarTest(t)
	for _, key := range []string{"gatus_url", "seerr_url"} {
		if _, err := database.Exec(`INSERT INTO app_settings (key, value) VALUES (?, '""')`, key); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := NewGatusService(database).GetStatus(context.Background()); !errors.Is(err, ErrNoGatus) {
		t.Errorf("service status: %v", err)
	}
	if _, err := NewSeerrService(database).GetRequests(context.Background()); !errors.Is(err, ErrNoSeerr) {
		t.Errorf("media requests: %v", err)
	}
}
