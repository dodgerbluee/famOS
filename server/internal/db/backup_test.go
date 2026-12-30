package db

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestUpdatingKeepsASafetyCopy(t *testing.T) {
	path := filepath.Join(t.TempDir(), "home.db")
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if copies, _ := filepath.Glob(path + ".before-*"); len(copies) != 0 {
		t.Fatalf("a new database was copied: %v", copies)
	}
	if _, err := d.Exec(`PRAGMA user_version = 0; INSERT INTO families (id, name) VALUES ('f', 'Kept')`); err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	copies, _ := filepath.Glob(path + ".before-*")
	if len(copies) != 1 {
		t.Fatalf("copies: %v", copies)
	}

	// A plain file copy would miss what is still in the write-ahead log.
	d.Exec(`INSERT INTO families (id, name) VALUES ('g', 'Recent')`)
	backup := filepath.Join(t.TempDir(), "sub", "backup.db")
	if err := d.Backup(backup); err != nil {
		t.Fatal(err)
	}
	if err := d.Backup(backup); err == nil {
		t.Fatal("overwrote an existing backup")
	}
	if info, err := os.Stat(backup); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("backup file: %v %v", info, err)
	}
	restored, err := New(backup)
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	var families, version int
	restored.QueryRow(`SELECT COUNT(*) FROM families`).Scan(&families)
	restored.QueryRow(`PRAGMA user_version`).Scan(&version)
	if families != 2 || version != len(migrations) {
		t.Fatalf("restored %d families at version %d", families, version)
	}
}

func TestDailyBackupsKeepAWeek(t *testing.T) {
	d, err := New(filepath.Join(t.TempDir(), "home.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	dir := filepath.Join(d.Dir(), "backups")
	if err := d.Backup(filepath.Join(dir, "mine.db")); err != nil {
		t.Fatal(err)
	}
	first := time.Date(2026, 12, 28, 9, 0, 0, 0, time.UTC)
	for hour := 0; hour < 9*24; hour += 6 {
		if err := d.DailyBackup(dir, first.Add(time.Duration(hour)*time.Hour), 7); err != nil {
			t.Fatal(err)
		}
	}
	daily, _ := filepath.Glob(filepath.Join(dir, "daily-*.db"))
	if len(daily) != 7 || filepath.Base(daily[6]) != "daily-2027-01-06.db" {
		t.Fatalf("daily copies: %v", daily)
	}
	if _, err := os.Stat(filepath.Join(dir, "mine.db")); err != nil {
		t.Fatal("removed a copy someone made themselves")
	}
}
