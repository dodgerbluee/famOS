package db

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSecretsAreEncrypted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	open := func() *DB {
		d, err := New(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := d.Migrate(); err != nil {
			t.Fatal(err)
		}
		return d
	}
	d := open()
	// As the version before encryption left it.
	if _, err := d.Exec(`INSERT INTO app_settings (key, value) VALUES ('seerr_api_key', '"hush"'), ('mqtt_password', '""'), ('seerr_url', '"http://seerr.test"');
		INSERT INTO ai_providers (id, name, url, api_key) VALUES ('a', 'A', 'http://ai.test', 'hush-too');
		INSERT INTO families (id, name) VALUES ('f', 'F'); INSERT INTO smart_home (family_id, token) VALUES ('f', 'hush-three');
		PRAGMA user_version = 9`); err != nil {
		t.Fatal(err)
	}
	d.Close()
	d = open()
	if d.setting("seerr_api_key") != "hush" || d.setting("mqtt_password") != "" || d.setting("seerr_url") != "http://seerr.test" {
		t.Fatal("settings changed")
	}
	var stored, token string
	d.QueryRow(`SELECT api_key FROM ai_providers`).Scan(&stored)
	d.QueryRow(`SELECT token FROM smart_home`).Scan(d.Secret(&token))
	if !strings.HasPrefix(stored, sealedPrefix) || d.Unseal(stored) != "hush-too" || token != "hush-three" {
		t.Fatalf("stored %q, token %q", stored, token)
	}
	d.Close()
	if file, err := os.ReadFile(path); err != nil || strings.Contains(string(file), "hush") {
		t.Fatalf("the file still holds a readable key (%v)", err)
	}
	if info, err := os.Stat(filepath.Join(filepath.Dir(path), keyFile)); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("key file: %v %v", info, err)
	}
	// A copy without its key still starts, and asks for the keys again.
	os.Remove(filepath.Join(filepath.Dir(path), keyFile))
	d = open()
	defer d.Close()
	if got := d.setting("seerr_api_key"); got != "" {
		t.Fatalf("read %q with another key", got)
	}
}

func TestAnUnfinishedKeyFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "test.db")
	key := filepath.Join(filepath.Dir(path), keyFile)
	// A full disk: nothing may be left under the real name.
	os.MkdirAll(filepath.Join(key+".unfinished", "x"), 0o755)
	if _, err := New(path); err == nil {
		t.Fatal("started without a key")
	}
	if _, err := os.Stat(key); !os.IsNotExist(err) {
		t.Fatalf("left a key file: %v", err)
	}
	os.RemoveAll(key + ".unfinished")

	// An empty one from before, while nothing is encrypted yet.
	os.WriteFile(key, nil, 0o600)
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if saved, _ := os.ReadFile(key); len(saved) != 32 {
		t.Fatalf("key has %d bytes", len(saved))
	}
	d.Exec(`INSERT INTO app_settings (key, value) VALUES ('seerr_api_key', ?)`, d.Seal(`"hush"`))
	d.Close()

	// With something encrypted, a new key would lose it for good.
	os.WriteFile(key, nil, 0o600)
	if _, err := New(path); err == nil || !strings.Contains(err.Error(), "restore it from a backup") {
		t.Fatalf("got %v", err)
	}
	if saved, _ := os.ReadFile(key); len(saved) != 0 {
		t.Fatal("replaced a key that is in use")
	}
}

// readable counts the keys that can be found in the raw files of a database.
func readable(t *testing.T, path string) (found int) {
	t.Helper()
	for _, file := range []string{path, path + "-wal", path + "-shm"} {
		content, err := os.ReadFile(file)
		if err != nil && !os.IsNotExist(err) {
			t.Fatal(err)
		}
		found += strings.Count(string(content), "plain-key-")
	}
	return found
}

// usedForYears is a database from before encryption, with keys that are in use, were
// replaced, and were deleted.
func usedForYears(t *testing.T) (path string) {
	t.Helper()
	path = filepath.Join(t.TempDir(), "home.db")
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	d.Close()
	old, err := sql.Open("sqlite", "file:"+path+"?_pragma=journal_mode(WAL)")
	if err != nil {
		t.Fatal(err)
	}
	old.SetMaxOpenConns(1)
	for i := range 300 {
		if _, err := old.Exec(`INSERT INTO ai_providers (id, name, url, api_key) VALUES (?1, ?1, 'http://ai.test', ?2);
			INSERT INTO calendar_sources (id, name, type, url, color) VALUES (?1, ?1, 'ics_url', 'https://calendar.test/' || ?2, '#fff')`,
			fmt.Sprint(i), fmt.Sprintf("plain-key-%d-%s", i, strings.Repeat("x", 200+i))); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := old.Exec(`UPDATE ai_providers SET api_key = 'plain-key-new-' || id WHERE id % 3 = 0; DELETE FROM ai_providers WHERE id % 3 = 1;
		DELETE FROM calendar_sources WHERE id % 2 = 0; PRAGMA user_version = 9`); err != nil {
		t.Fatal(err)
	}
	old.Close()
	return path
}

func TestOldKeysLeaveTheFiles(t *testing.T) {
	path := usedForYears(t)
	if before := readable(t, path); before < 200 {
		t.Fatalf("only %d readable keys to begin with", before)
	}
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	// These are also the files that a kill would leave.
	if left := readable(t, path); left != 0 {
		t.Fatalf("%d keys can be read while running", left)
	}
	var key, address string
	if err := d.QueryRow(`SELECT a.api_key, c.url FROM ai_providers a, calendar_sources c WHERE a.id = '5' AND c.id = '5'`).Scan(d.Secret(&key), d.Secret(&address)); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(key, "plain-key-5-") || !strings.HasPrefix(address, "https://calendar.test/plain-key-5-") {
		t.Fatalf("key %q, address %q", key, address)
	}
	d.Exec(`UPDATE ai_providers SET api_key = ? WHERE id = '5'`, d.Seal("plain-key-again"))
	d.Exec(`DELETE FROM ai_providers WHERE id = '6'`)
	if left := readable(t, path); left != 0 {
		t.Fatalf("%d keys can be read after a change", left)
	}
	d.Close()
	if left := readable(t, path); left != 0 {
		t.Fatalf("%d keys can be read after a stop", left)
	}
}

func TestClearingOldKeysIsTriedAgain(t *testing.T) {
	path := usedForYears(t)
	// Another reader is in the way, so the first start cannot finish it.
	reader, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()
	inTheWay, err := reader.Begin()
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := inTheWay.QueryRow(`SELECT COUNT(*) FROM ai_providers`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	d.Exec(`PRAGMA busy_timeout = 50`)
	if err := d.Migrate(); err != nil {
		t.Fatalf("did not start: %v", err)
	}
	if readable(t, path) == 0 {
		t.Fatal("nothing was in the way, so this test proves nothing")
	}
	inTheWay.Rollback()
	reader.Close()
	d.Close()
	if d, err = New(path); err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if left := readable(t, path); left != 0 {
		t.Fatalf("%d keys can be read after the next start", left)
	}
}

func TestClearingOldKeysNeverStopsAStart(t *testing.T) {
	path := usedForYears(t)
	start := func() *DB {
		t.Helper()
		d, err := New(path)
		if err != nil {
			t.Fatal(err)
		}
		if err := d.Migrate(); err != nil {
			t.Fatalf("did not start: %v", err)
		}
		return d
	}
	mark := func(d *DB) (mark int) {
		t.Helper()
		if err := d.QueryRow(`PRAGMA application_id`).Scan(&mark); err != nil {
			t.Fatal(err)
		}
		return mark
	}

	// Too little room: it starts anyway, and does not begin.
	measure := freeSpace
	t.Cleanup(func() { freeSpace = measure })
	freeSpace = func(string) (uint64, error) { return 1 << 20, nil }
	d := start()
	if err := d.clearOldKeys(); err == nil || !strings.Contains(err.Error(), "1 MB is free") {
		t.Fatalf("without room: %v", err)
	}
	if mark(d) != oldKeysInside || readable(t, path) == 0 {
		t.Fatal("without room, it did not stay on the list")
	}
	freeSpace = measure

	// As a kill in the middle leaves it: the next start leaves it out, the one after tries again.
	if err := d.markOldKeys(clearingOldKeys); err != nil {
		t.Fatal(err)
	}
	d.Close()
	os.WriteFile(path+".clearing", []byte("half"), 0o600)
	os.WriteFile(path+".clearing-journal", []byte("half"), 0o600)
	d = start()
	if hasContent(path+".clearing") || hasContent(path+".clearing-journal") {
		t.Fatal("left half a copy")
	}
	if mark(d) != oldKeysInside || readable(t, path) == 0 {
		t.Fatal("tried again right after it was cut short")
	}
	d.Close()
	d = start()
	defer d.Close()
	if mark(d) != 0 {
		t.Fatal("not done")
	}
	if left := readable(t, path); left != 0 {
		t.Fatalf("%d keys can be read", left)
	}
	if left, _ := filepath.Glob(filepath.Join(filepath.Dir(path), "*clearing*")); len(left) != 0 {
		t.Fatalf("temporary files left: %v", left)
	}
}

func TestRoomToClearIsMeasured(t *testing.T) {
	d, err := New(usedForYears(t))
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.roomToClear(d.path); err != nil {
		t.Fatal(err)
	}
	if free, err := freeSpace(t.TempDir()); err != nil || free == 0 {
		t.Fatalf("free space: %d %v", free, err)
	}
}

func TestClearingOldKeysKeepsTheFileInPlace(t *testing.T) {
	target := usedForYears(t)
	path := filepath.Join(t.TempDir(), "link.db")
	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.Close()
	if err := d.Migrate(); err != nil {
		t.Fatal(err)
	}
	if info, err := os.Lstat(path); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the link was replaced: %v %v", info, err)
	}
	if info, err := os.Stat(target); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("rights changed: %v %v", info, err)
	}
	if left := readable(t, target); left != 0 {
		t.Fatalf("%d keys can be read", left)
	}
	var mode string
	var providers int
	d.QueryRow(`PRAGMA journal_mode`).Scan(&mode)
	d.QueryRow(`SELECT COUNT(*) FROM ai_providers`).Scan(&providers)
	if mode != "wal" || providers != 200 {
		t.Fatalf("journal %q, %d providers", mode, providers)
	}
}
