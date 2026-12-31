package db

import (
	"crypto/cipher"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"time"

	_ "modernc.org/sqlite"
)

type DB struct {
	*sql.DB
	path string
	key  cipher.AEAD
}

func New(path string) (*DB, error) {
	if path != ":memory:" {
		if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
			return nil, fmt.Errorf("create data dir: %w", err)
		}
	}

	// It holds the keys of every connected service, so only this user may read it.
	if path != ":memory:" {
		file, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE, 0600)
		if err != nil {
			return nil, fmt.Errorf("open database: %w", err)
		}
		file.Close()
		_ = os.Chmod(path, 0600)
	}

	sqlDB, err := sql.Open("sqlite", sqliteDSN(path))
	if err != nil {
		return nil, fmt.Errorf("open database: %w", err)
	}

	if err := sqlDB.Ping(); err != nil {
		sqlDB.Close()
		return nil, fmt.Errorf("ping database: %w", err)
	}

	sqlDB.SetMaxOpenConns(1)
	sqlDB.SetMaxIdleConns(1)
	// A Rows cursor holds that one connection until Close. Another Query/Exec
	// in the same goroutine before Close waits forever.

	key, err := loadKey(path)
	if err != nil {
		sqlDB.Close()
		return nil, err
	}
	return &DB{sqlDB, path, key}, nil
}

// sqliteDSN applies pragmas on every connection. modernc.org/sqlite ignores
// the mattn-style _busy_timeout query keys, so concurrent requests were
// hitting SQLITE_BUSY immediately (dashboard 500s, refresh treated as setup).
var memSeq atomic.Uint64

func sqliteDSN(path string) string {
	// secure_delete overwrites what is replaced or deleted. Without it, a key stays
	// readable in the unused parts of the file after it was encrypted or removed.
	pragmas := "_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=secure_delete(1)"
	if path == ":memory:" {
		name := fmt.Sprintf("mem-%d-%d", os.Getpid(), memSeq.Add(1))
		return "file:" + name + "?mode=memory&cache=shared&" + pragmas
	}
	return "file:" + path + "?" + pragmas + "&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
}

// Backup writes a complete copy to a new file. It is safe while the app runs,
// unlike copying the database file, which leaves out recent changes.
func (d *DB) Backup(path string) error {
	if _, err := os.Stat(path); err == nil {
		return fmt.Errorf("%s already exists", path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if _, err := d.Exec(`VACUUM INTO ?`, path); err != nil {
		os.Remove(path)
		return err
	}
	return os.Chmod(path, 0o600)
}

// DailyBackup keeps one copy for each of the last days in dir. It does nothing
// when today's copy is already there, and it removes only copies it named.
func (d *DB) DailyBackup(dir string, now time.Time, days int) error {
	today := filepath.Join(dir, "daily-"+now.Format(time.DateOnly)+".db")
	if _, err := os.Stat(today); err == nil {
		return nil
	}
	if err := d.Backup(today); err != nil {
		return err
	}
	copies, err := filepath.Glob(filepath.Join(dir, "daily-????-??-??.db"))
	if err != nil {
		return err
	}
	slices.Sort(copies)
	for ; len(copies) > days; copies = copies[1:] {
		if err := os.Remove(copies[0]); err != nil {
			return err
		}
	}
	return nil
}

// Dir is the folder the database is in, or "" when it is only in memory.
func (d *DB) Dir() string {
	if d.path == ":memory:" {
		return ""
	}
	return filepath.Dir(d.path)
}
