package db

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// olderDatabase is one that still has an update to go.
func olderDatabase(t *testing.T) (path string, start func() (*DB, error)) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "home.db")
	start = func() (*DB, error) {
		d, err := New(path)
		if err != nil {
			return nil, err
		}
		if err := d.Migrate(); err != nil {
			d.Close()
			return nil, err
		}
		return d, nil
	}
	d, err := start()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO families (id, name) VALUES ('f', 'First'); PRAGMA user_version = 9`); err != nil {
		t.Fatal(err)
	}
	d.Close()
	return path, start
}

func inCopy(t *testing.T, path string) (families, version int) {
	t.Helper()
	version, err := checkCopy(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	copied, err := sql.Open("sqlite", "file:"+path+"?mode=ro&immutable=1")
	if err != nil {
		t.Fatal(err)
	}
	defer copied.Close()
	if err := copied.QueryRow(`SELECT COUNT(*) FROM families`).Scan(&families); err != nil {
		t.Fatal(err)
	}
	return families, version
}

func TestNoUpdateWithoutACopy(t *testing.T) {
	path, start := olderDatabase(t)
	first := fmt.Sprintf("%s.before-v%d", path, len(migrations))
	// Nothing can be written there, as on a full disk.
	if err := os.MkdirAll(filepath.Join(first+".unfinished", "x"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := start(); err == nil || !strings.Contains(err.Error(), "was not updated") {
		t.Fatalf("updated without a copy: %v", err)
	}
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	var version int
	d.QueryRow(`PRAGMA user_version`).Scan(&version)
	d.Close()
	if version != 9 {
		t.Fatalf("the database moved to version %d", version)
	}

	// Room again, and an earlier copy that was cut short.
	os.RemoveAll(first + ".unfinished")
	os.WriteFile(first, nil, 0o600)
	os.WriteFile(first+".unfinished", []byte("half"), 0o600)
	if d, err = start(); err != nil {
		t.Fatal(err)
	}
	d.Close()
	if families, version := inCopy(t, first); families != 1 || version != 9 {
		t.Fatalf("copy has %d families at version %d", families, version)
	}
	if _, err := os.Stat(first + ".unfinished"); !os.IsNotExist(err) {
		t.Fatalf("left an unfinished copy: %v", err)
	}
}

func TestGoingBackAndUpdatingAgainKeepsBothCopies(t *testing.T) {
	path, start := olderDatabase(t)
	d, err := start()
	if err != nil {
		t.Fatal(err)
	}
	d.Close()
	first := fmt.Sprintf("%s.before-v%d", path, len(migrations))
	original, err := os.ReadFile(first)
	if err != nil {
		t.Fatal(err)
	}

	// Back to the copy, used for a while with the older version, then updated again.
	os.Remove(path + "-wal")
	os.Remove(path + "-shm")
	os.WriteFile(path, original, 0o600)
	d, _ = New(path)
	d.Exec(`INSERT INTO families (id, name) VALUES ('g', 'In between')`)
	d.Close()
	if d, err = start(); err != nil {
		t.Fatal(err)
	}
	d.Close()
	if now, _ := os.ReadFile(first); string(now) != string(original) {
		t.Fatal("the first copy changed")
	}
	dated, _ := filepath.Glob(first + "-from-v9-*")
	if len(dated) != 1 {
		t.Fatalf("dated copies: %v", dated)
	}
	if families, version := inCopy(t, dated[0]); families != 2 || version != 9 {
		t.Fatalf("second copy has %d families at version %d", families, version)
	}
}

func TestAnUpdateThatKeepsFailingMakesOneCopy(t *testing.T) {
	path, start := olderDatabase(t)
	d, _ := New(path)
	if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES ('seerr_api_key', '"k"');
		CREATE TRIGGER stop BEFORE UPDATE ON app_settings BEGIN SELECT RAISE(ABORT, 'boom'); END`); err != nil {
		t.Fatal(err)
	}
	d.Close()
	for range 3 {
		if _, err := start(); err == nil || !strings.Contains(err.Error(), "boom") {
			t.Fatalf("got %v", err)
		}
	}
	if copies, _ := filepath.Glob(path + ".before-*"); len(copies) != 1 {
		t.Fatalf("copies: %v", copies)
	}
}

func TestADamagedCopyIsNoticed(t *testing.T) {
	path, start := olderDatabase(t)
	d, err := start()
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	copied := path + ".copy"
	if err := d.Backup(copied); err != nil {
		t.Fatal(err)
	}
	content, _ := os.ReadFile(copied)
	os.WriteFile(copied, content[:len(content)/2], 0o600)
	if _, err := checkCopy(copied); err == nil {
		t.Fatal("half a copy passed for a whole one")
	}
}
