package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestServerMakesItsOwnSessionSecret(t *testing.T) {
	folder := filepath.Join(t.TempDir(), "data")
	load := func(given string) string {
		t.Helper()
		cfg := &Config{DatabasePath: filepath.Join(folder, "home.db"), SessionSecret: given}
		if err := cfg.EnsureSessionSecret(); err != nil {
			t.Fatal(err)
		}
		return cfg.SessionSecret
	}
	made := load("")
	if len(made) != 64 {
		t.Fatalf("secret has %d characters", len(made))
	}
	if load("") != made || load("change-me-in-production") != made {
		t.Error("the secret changed after a restart")
	}
	if load("my own") != "my own" {
		t.Error("the given secret was replaced")
	}
	info, err := os.Stat(filepath.Join(folder, "session-secret"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("file: %v, %v", info, err)
	}
}
