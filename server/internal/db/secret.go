package db

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/sandershome/server/internal/logs"
)

const (
	sealedPrefix = "enc:v1:"
	keyFile      = "encryption-key"
)

// loadKey reads the key that encrypts the passwords and keys of other services,
// and makes it on first use. It lives next to the database in a file of its own,
// so a copy of only the database does not reveal them.
func loadKey(databasePath string) (cipher.AEAD, error) {
	key := make([]byte, 32)
	if databasePath == ":memory:" {
		rand.Read(key)
	} else {
		path := filepath.Join(filepath.Dir(databasePath), keyFile)
		saved, err := os.ReadFile(path)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			rand.Read(key)
			file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
			if err != nil {
				return nil, fmt.Errorf("make the encryption key: %w", err)
			}
			_, err = file.Write(key)
			if err := errors.Join(err, file.Sync(), file.Close()); err != nil {
				return nil, fmt.Errorf("save the encryption key: %w", err)
			}
		case err != nil:
			return nil, fmt.Errorf("read the encryption key: %w", err)
		case len(saved) != len(key):
			return nil, fmt.Errorf("%s is damaged: restore it from a backup, or delete it and enter the keys of your services again", path)
		default:
			key = saved
		}
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// Seal encrypts a secret before it is stored. Nothing, also as JSON, stays nothing.
func (d *DB) Seal(secret string) string {
	if secret == "" || secret == `""` {
		return secret
	}
	nonce := make([]byte, d.key.NonceSize())
	rand.Read(nonce)
	return sealedPrefix + base64.RawStdEncoding.EncodeToString(d.key.Seal(nonce, nonce, []byte(secret), nil))
}

// Unseal reads what Seal stored. A secret from another key counts as missing, so
// the service asks for it again instead of the app not starting.
func (d *DB) Unseal(stored string) string {
	encoded, sealed := strings.CutPrefix(stored, sealedPrefix)
	if !sealed {
		return stored
	}
	data, err := base64.RawStdEncoding.DecodeString(encoded)
	if err == nil && len(data) >= d.key.NonceSize() {
		var secret []byte
		if secret, err = d.key.Open(nil, data[:d.key.NonceSize()], data[d.key.NonceSize():], nil); err == nil {
			return string(secret)
		}
	}
	logs.Warnf("a saved password or key cannot be read with this %s file, so enter it again in Settings", keyFile)
	return ""
}

// Secret lets Scan read a sealed column into to.
func (d *DB) Secret(to *string) *Secret { return &Secret{d, to} }

type Secret struct {
	db *DB
	to *string
}

func (s *Secret) Scan(value any) error {
	switch value := value.(type) {
	case nil:
		*s.to = ""
	case string:
		*s.to = s.db.Unseal(value)
	case []byte:
		*s.to = s.db.Unseal(string(value))
	default:
		return fmt.Errorf("cannot read a secret from %T", value)
	}
	return nil
}

// sealSecrets encrypts what earlier versions stored as plain text.
func sealSecrets(d *DB) error {
	for _, c := range []struct{ table, column, where string }{
		{"app_settings", "value", `(key LIKE '%\_password' ESCAPE '\' OR key LIKE '%\_api\_key' ESCAPE '\' OR key LIKE '%\_token' ESCAPE '\' OR key LIKE '%\_secret' ESCAPE '\')`},
		{"ai_providers", "api_key", "1"},
		{"immich_sources", "api_key", "1"},
		{"music_servers", "token", "1"},
		{"smart_home", "token", "1"},
		{"calendar_sources", "password_encrypted", "1"},
		{"oauth_providers", "client_secret", "1"},
	} {
		rows, err := d.Query(fmt.Sprintf(`SELECT rowid, %[2]s FROM %[1]s WHERE COALESCE(%[2]s, '') NOT IN ('', '""') AND %[3]s`, c.table, c.column, c.where))
		if err != nil {
			return err
		}
		plain := map[int64]string{}
		for rows.Next() {
			var id int64
			var value string
			if err := rows.Scan(&id, &value); err != nil {
				rows.Close()
				return err
			}
			if !strings.HasPrefix(value, sealedPrefix) {
				plain[id] = value
			}
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil {
			return err
		}
		for id, value := range plain {
			if _, err := d.Exec(fmt.Sprintf(`UPDATE %s SET %s = ? WHERE rowid = ?`, c.table, c.column), d.Seal(value), id); err != nil {
				return err
			}
		}
	}
	return nil
}
