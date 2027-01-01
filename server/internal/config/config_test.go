package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAnUnknownTimezoneFallsBackToUTC(t *testing.T) {
	for _, zone := range []string{"", "Mars/Olympus"} {
		t.Setenv("TZ", zone)
		if cfg := Load(); cfg.Timezone != "UTC" {
			t.Errorf("TZ=%q gives %q", zone, cfg.Timezone)
		}
	}
}

func TestAnOlderDatabaseKeepsItsName(t *testing.T) {
	folder := t.TempDir()
	at := func(name string) string { return filepath.Join(folder, name) }
	uses := func(setting, want string) {
		t.Helper()
		t.Setenv("DATABASE_PATH", at(setting))
		if got := Load().DatabasePath; got != at(want) {
			t.Errorf("DATABASE_PATH %s uses %s, want %s", setting, filepath.Base(got), want)
		}
	}
	write := func(name string) {
		if err := os.WriteFile(at(name), []byte("x"), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	uses("famos.db", "famos.db")
	uses("sandershome.db", "sandershome.db")
	write("sandershome.db")
	uses("famos.db", "sandershome.db")
	uses("home.db", "home.db")
	write("famos.db")
	uses("famos.db", "famos.db")
	uses("sandershome.db", "sandershome.db")

	t.Chdir(folder)
	t.Setenv("DATABASE_PATH", "")
	if err := os.Mkdir("data", 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename("sandershome.db", "data/sandershome.db"); err != nil {
		t.Fatal(err)
	}
	if got := Load().DatabasePath; got != "data/sandershome.db" {
		t.Errorf("without DATABASE_PATH: %s", got)
	}
}

func TestAWrongPortStopsTheStart(t *testing.T) {
	for value, want := range map[string]int{"": 8080, "9000": 9000, " 9000 ": 9000, "web": 0, "0": 0, "70000": 0, "-1": 0} {
		t.Setenv("PORT", value)
		cfg := Load()
		if err := cfg.Check(); cfg.Port != want || (err == nil) != (want != 0) {
			t.Errorf("PORT=%q gives %d, %v", value, cfg.Port, err)
		}
	}
}
