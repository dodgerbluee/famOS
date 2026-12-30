package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// EnsureSessionSecret gives a server without its own SESSION_SECRET a random one,
// kept beside the database. The example values are public, so they count as none.
func (c *Config) EnsureSessionSecret() error {
	switch c.SessionSecret {
	case "", "change-me-in-production", "generate-a-random-string-here":
	default:
		return nil
	}
	path := filepath.Join(filepath.Dir(c.DatabasePath), "session-secret")
	saved, err := os.ReadFile(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("read session secret: %w", err)
	}
	if c.SessionSecret = strings.TrimSpace(string(saved)); len(c.SessionSecret) >= 32 {
		return nil
	}
	random := make([]byte, 32)
	if _, err := rand.Read(random); err != nil {
		return err
	}
	c.SessionSecret = hex.EncodeToString(random)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if err := os.WriteFile(path, []byte(c.SessionSecret+"\n"), 0o600); err != nil {
		return fmt.Errorf("save session secret: %w", err)
	}
	return nil
}
