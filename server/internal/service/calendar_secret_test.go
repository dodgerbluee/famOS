package service

import (
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

func TestPrivateCalendarAddressesAreEncrypted(t *testing.T) {
	database, err := db.New(filepath.Join(t.TempDir(), "home.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer database.Close()
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}
	calendar := NewCalendarService(database, time.UTC)
	source, err := calendar.CreateSource("School", "ics_url", "https://calendar.test/private-one", "", "", "", "#fff", 5)
	if err != nil {
		t.Fatal(err)
	}
	check := func(want string) {
		t.Helper()
		var stored string
		if err := database.QueryRow(`SELECT url FROM calendar_sources WHERE id = ?`, source.ID).Scan(&stored); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(stored, "private") || database.Unseal(stored) != want {
			t.Fatalf("stored as %q", stored)
		}
		if sources, err := calendar.ListSources(); err != nil || sources[0].URL != want {
			t.Fatalf("read back as %+v (%v)", sources, err)
		}
	}
	check("https://calendar.test/private-one")
	moved := "https://calendar.test/private-two"
	if err := calendar.UpdateSource(source.ID, nil, nil, &moved, nil, nil, nil, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	check(moved)
}
