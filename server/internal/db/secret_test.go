package db

import (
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
