package service

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestTidyUploadsKeepsWhatIsUsed(t *testing.T) {
	_, database, _ := setupCalendarTest(t)
	dir := t.TempDir()
	name := func(digit string) string { return digit + "0000000-0000-0000-0000-000000000000.jpg" }
	now := time.Now()
	add := func(file string, age time.Duration) {
		t.Helper()
		path := filepath.Join(dir, file)
		if err := os.WriteFile(path, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(path, now.Add(-age), now.Add(-age))
	}
	there := func(file string) bool {
		_, err := os.Stat(filepath.Join(dir, file))
		return err == nil
	}
	tidy := func(at time.Time) {
		t.Helper()
		if err := TidyUploads(context.Background(), database, dir, at); err != nil {
			t.Fatal(err)
		}
	}
	const week = 7 * 24 * time.Hour
	add(name("1"), week) // used
	add(name("2"), week) // forgotten
	add(name("3"), time.Hour)
	add(".upload-123", week)
	add("notes.txt", week)
	set := func(value string) {
		t.Helper()
		if _, err := database.Exec(`INSERT INTO app_settings (key, value) VALUES ('screensaver_photos', ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`, value); err != nil {
			t.Fatal(err)
		}
	}
	set(`["/api/uploads/` + name("1") + `"]`)

	tidy(now)
	for file, want := range map[string]bool{name("1"): true, name("2"): false, "removed/" + name("2"): true, name("3"): true, ".upload-123": false, "notes.txt": true} {
		if there(file) != want {
			t.Errorf("after the first clean-up %s: there %v, want %v", file, !want, want)
		}
	}
	// An older copy of the database that still shows the photo was put back.
	set(`["/api/uploads/` + name("2") + `"]`)
	tidy(now)
	if !there(name("2")) || there(name("1")) {
		t.Fatal("a photo in use again did not come back, or an unused one stayed")
	}
	tidy(now.Add(40 * 24 * time.Hour))
	if there("removed/"+name("1")) || !there(name("2")) {
		t.Fatal("after a month the unused photo should be gone, and only that one")
	}
}
