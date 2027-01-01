package db

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"syscall"

	"github.com/dodgerbluee/famOS/server/internal/logs"
)

const (
	sealedPrefix = "enc:v1:"
	keyFile      = "encryption-key"
)

// loadKey reads the key that encrypts the passwords and keys of other services,
// and makes it on first use. It lives next to the database in a file of its own,
// so a copy of only the database does not reveal them. inUse says whether anything
// was encrypted already.
func loadKey(databasePath string, inUse func() bool) (cipher.AEAD, error) {
	key := make([]byte, 32)
	if databasePath == ":memory:" {
		rand.Read(key)
	} else {
		path := filepath.Join(filepath.Dir(databasePath), keyFile)
		saved, err := os.ReadFile(path)
		switch {
		case errors.Is(err, fs.ErrNotExist), err == nil && len(saved) == 0 && !inUse():
			rand.Read(key)
			if err := saveKey(path, key); err != nil {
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

// saveKey writes the file under another name first, so a full disk or a power cut
// leaves no half a key behind.
func saveKey(path string, key []byte) error {
	unfinished := path + ".unfinished"
	defer os.Remove(unfinished)
	file, err := os.OpenFile(unfinished, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = file.Write(key)
	if err := errors.Join(err, file.Sync(), file.Close()); err != nil {
		return err
	}
	return moveInto(unfinished, path)
}

// sealed lists every column that holds a secret, and which rows of it do.
var sealed = []struct{ table, column, where string }{
	{"app_settings", "value", `(key LIKE '%\_password' ESCAPE '\' OR key LIKE '%\_api\_key' ESCAPE '\' OR key LIKE '%\_token' ESCAPE '\' OR key LIKE '%\_secret' ESCAPE '\')`},
	{"ai_providers", "api_key", "1"},
	{"immich_sources", "api_key", "1"},
	{"music_servers", "token", "1"},
	{"smart_home", "token", "1"},
	{"calendar_sources", "password_encrypted", "1"},
	// The private address of a calendar is all that someone needs to read it.
	{"calendar_sources", "url", "1"},
	{"oauth_providers", "client_secret", "1"},
}

func anySealed(database *sql.DB) bool {
	for _, c := range sealed {
		var found bool
		// A table that is not there yet holds nothing.
		if err := database.QueryRow(fmt.Sprintf(`SELECT EXISTS(SELECT 1 FROM %s WHERE %s LIKE '%s%%')`, c.table, c.column, sealedPrefix)).Scan(&found); err == nil && found {
			return true
		}
	}
	return false
}

// sealSecrets encrypts what earlier versions stored as plain text.
func sealSecrets(d *DB) error {
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, c := range sealed {
		rows, err := tx.Query(fmt.Sprintf(`SELECT rowid, %[2]s FROM %[1]s WHERE COALESCE(%[2]s, '') NOT IN ('', '""') AND %[3]s`, c.table, c.column, c.where))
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
			if _, err := tx.Exec(fmt.Sprintf(`UPDATE %s SET %s = ? WHERE rowid = ?`, c.table, c.column), d.Seal(value), id); err != nil {
				return err
			}
		}
	}
	// Kept in the file itself, so a start that is cut short does this at the next one.
	if _, err := tx.Exec(fmt.Sprintf(`PRAGMA application_id = %d`, oldKeysInside)); err != nil {
		return err
	}
	return tx.Commit()
}

// These mark a database whose unused parts can still hold readable keys.
const (
	oldKeysInside = 0x6b657973
	// clearingOldKeys stays behind when the server was stopped in the middle of it.
	clearingOldKeys = 0x6b657974
)

var errClearingCutShort = errors.New("the server stopped while it did this at the last start, so this start leaves it out")

// clearOldKeys replaces the file by one with only what is in use, after its keys were
// encrypted. What was changed or removed before that, even long ago, otherwise stays
// readable in unused parts of the file and in the log beside it.
func (d *DB) clearOldKeys() error {
	var mark int
	if err := d.QueryRow(`PRAGMA application_id`).Scan(&mark); err != nil {
		return err
	}
	if mark != oldKeysInside && mark != clearingOldKeys {
		return nil
	}
	if d.path == ":memory:" {
		_, err := d.Exec(`VACUUM; PRAGMA application_id = 0`)
		return err
	}
	path, err := filepath.EvalSymlinks(d.path)
	if err != nil {
		return err
	}
	// One that was cut short. Its keys are encrypted, but it takes up room.
	fresh := path + ".clearing"
	if err := removeCopy(fresh); err != nil {
		return err
	}
	if mark == clearingOldKeys {
		// Something may be killing the server for it. It must not stop every start.
		return errors.Join(errClearingCutShort, d.markOldKeys(oldKeysInside))
	}
	if err := d.roomToClear(path); err != nil {
		return err
	}
	if err := d.markOldKeys(clearingOldKeys); err != nil {
		return err
	}
	if err := d.replaceFile(path, fresh); err != nil {
		removeCopy(fresh)
		return errors.Join(err, d.markOldKeys(oldKeysInside))
	}
	return nil
}

func (d *DB) markOldKeys(mark int) error {
	_, err := d.Exec(fmt.Sprintf(`PRAGMA application_id = %d`, mark))
	return err
}

// replaceFile makes a checked copy on disk next to the database and gives it the
// database's name. VACUUM would do it in place, but it writes everything twice, in one
// go, and that made containers with a memory limit run out of it.
func (d *DB) replaceFile(path, fresh string) (err error) {
	// A command such as reset-password waits in open until the new file is in place.
	unlock, err := lockFolder(path, syscall.LOCK_EX)
	if err != nil {
		return fmt.Errorf("could not keep others out: %w", err)
	}
	defer unlock()
	// The connection starts anew either way, which also ends the lock below.
	defer func() {
		d.DB.Close()
		again, openErr := connect(d.path)
		if openErr == nil {
			d.DB = again
		}
		err = errors.Join(err, openErr)
	}()
	// Without its log the database is one file, and this fails while anyone else had it open before.
	var mode string
	if err := d.QueryRow(`PRAGMA locking_mode = EXCLUSIVE`).Scan(&mode); err != nil {
		return err
	}
	if err := d.QueryRow(`PRAGMA journal_mode = DELETE`).Scan(&mode); err != nil {
		return err
	}
	if mode != "delete" {
		return errors.New("something else is using the database")
	}
	if err := d.copyTo(fresh); err != nil {
		return err
	}
	if err := finishCopy(path, fresh); err != nil {
		return err
	}
	// Everything in it is committed. It belongs to the old file and must not meet the new one.
	if err := os.Remove(path + "-journal"); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return putInPlace(fresh, path)
}

// finishCopy takes the mark off the copy, and gives it the owner and rights of the original.
func finishCopy(original, fresh string) error {
	copied, err := sql.Open("sqlite", "file:"+fresh)
	if err != nil {
		return err
	}
	_, err = copied.Exec(`PRAGMA application_id = 0`)
	if err := errors.Join(err, copied.Close()); err != nil {
		return err
	}
	was, err := os.Stat(original)
	if err != nil {
		return err
	}
	now, err := os.Stat(fresh)
	if err != nil {
		return err
	}
	if err := os.Chmod(fresh, was.Mode().Perm()); err != nil {
		return err
	}
	owner, _ := was.Sys().(*syscall.Stat_t)
	mine, _ := now.Sys().(*syscall.Stat_t)
	if owner != nil && mine != nil && (owner.Uid != mine.Uid || owner.Gid != mine.Gid) {
		if err := os.Chown(fresh, int(owner.Uid), int(owner.Gid)); err != nil {
			return err
		}
	}
	return syncFile(fresh)
}

// roomToClear checks that a copy of what is in use fits next to the database.
func (d *DB) roomToClear(path string) error {
	var pages, unused, size uint64
	if err := d.QueryRow(`SELECT page_count, freelist_count, page_size FROM pragma_page_count, pragma_freelist_count, pragma_page_size`).Scan(&pages, &unused, &size); err != nil {
		return err
	}
	const spare = 16 << 20
	needed := (pages-unused)*size + spare
	room, err := freeSpace(filepath.Dir(path))
	if err != nil {
		return err
	}
	if room < needed {
		return fmt.Errorf("%d MB is free and it needs %d MB", room>>20, needed>>20)
	}
	return nil
}

var putInPlace = moveInto

var freeSpace = func(folder string) (uint64, error) {
	var disk syscall.Statfs_t
	if err := syscall.Statfs(folder, &disk); err != nil {
		return 0, err
	}
	return uint64(disk.Bavail) * uint64(disk.Bsize), nil
}
