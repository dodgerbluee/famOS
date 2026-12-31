package db

import (
	"crypto/cipher"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"sync/atomic"
	"syscall"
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

	sqlDB, err := open(path)
	if err != nil {
		return nil, err
	}
	key, err := loadKey(path, func() bool { return anySealed(sqlDB) })
	if err != nil {
		sqlDB.Close()
		return nil, err
	}
	return &DB{sqlDB, path, key}, nil
}

// open waits while a first start replaces the file. Whoever opened the old one then
// would write to a file that is gone, and use the log of the new one with it.
func open(path string) (*sql.DB, error) {
	if path != ":memory:" {
		// Without the lock the file is not replaced either: see replaceFile.
		if unlock, err := lockFolder(path, syscall.LOCK_SH); err == nil {
			defer unlock()
		}
	}
	return connect(path)
}

// lockFolder is held on the folder of the database, so it needs no file of its own, and
// it ends with the process that has it.
func lockFolder(path string, how int) (unlock func(), err error) {
	if target, err := filepath.EvalSymlinks(path); err == nil {
		path = target
	}
	folder, err := os.Open(filepath.Dir(path))
	if err != nil {
		return nil, err
	}
	for {
		if err = syscall.Flock(int(folder.Fd()), how); err != syscall.EINTR {
			break
		}
	}
	if err != nil {
		folder.Close()
		return nil, err
	}
	return func() { folder.Close() }, nil
}

func connect(path string) (*sql.DB, error) {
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
	return sqlDB, nil
}

// sqliteDSN applies pragmas on every connection. modernc.org/sqlite ignores
// the mattn-style _busy_timeout query keys, so concurrent requests were
// hitting SQLITE_BUSY immediately (dashboard 500s, refresh treated as setup).
var memSeq atomic.Uint64

func sqliteDSN(path string) string {
	// secure_delete overwrites what is replaced or deleted from now on. It does nothing
	// about what was left behind before: see clearOldKeys.
	pragmas := "_pragma=busy_timeout(10000)&_pragma=foreign_keys(1)&_pragma=secure_delete(1)"
	if path == ":memory:" {
		name := fmt.Sprintf("mem-%d-%d", os.Getpid(), memSeq.Add(1))
		return "file:" + name + "?mode=memory&cache=shared&" + pragmas
	}
	return "file:" + path + "?" + pragmas + "&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"
}

// Backup writes a complete copy to a new file. It is safe while the app runs,
// unlike copying the database file, which leaves out recent changes. The file only
// gets its name once it is complete, so one that is there can be relied on.
func (d *DB) Backup(path string) error {
	if hasContent(path) {
		return fmt.Errorf("%s already exists", path)
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	unfinished := path + ".unfinished"
	if err := removeCopy(unfinished); err != nil {
		return err
	}
	defer removeCopy(unfinished)
	if err := d.copyTo(unfinished); err != nil {
		return err
	}
	return moveInto(unfinished, path)
}

// copyTo writes a copy, and reads it back before calling it good.
func (d *DB) copyTo(path string) error {
	if _, err := d.Exec(`VACUUM INTO ?`, path); err != nil {
		return err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		return err
	}
	if err := syncFile(path); err != nil {
		return err
	}
	var version int
	if err := d.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return err
	}
	if copied, err := checkCopy(path); err != nil {
		return err
	} else if copied != version {
		return fmt.Errorf("the copy says it is version %d, not %d", copied, version)
	}
	return nil
}

// removeCopy takes away a copy that was not finished, with the journal that a kill leaves.
func removeCopy(path string) error {
	for _, file := range []string{path, path + "-journal"} {
		if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

// checkCopy reads a whole copy and returns the version it was made from.
func checkCopy(path string) (version int, err error) {
	if !hasContent(path) {
		return 0, errors.New("the copy is empty")
	}
	copied, err := sql.Open("sqlite", "file:"+path+"?mode=ro&immutable=1")
	if err != nil {
		return 0, err
	}
	defer copied.Close()
	var result string
	if err := copied.QueryRow(`PRAGMA integrity_check(1)`).Scan(&result); err != nil {
		return 0, fmt.Errorf("the copy cannot be read: %w", err)
	}
	if result != "ok" {
		return 0, fmt.Errorf("the copy is damaged: %s", result)
	}
	return version, copied.QueryRow(`PRAGMA user_version`).Scan(&version)
}

func hasContent(path string) bool {
	info, err := os.Stat(path)
	return err == nil && info.Size() > 0
}

func syncFile(path string) error {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return err
	}
	return errors.Join(file.Sync(), file.Close())
}

// moveInto gives a finished file its name, and makes sure the name survives a power cut.
func moveInto(from, to string) error {
	if err := os.Rename(from, to); err != nil {
		return err
	}
	if folder, err := os.Open(filepath.Dir(to)); err == nil {
		_ = folder.Sync() // Not every file system can do this for a folder.
		folder.Close()
	}
	return nil
}

// DailyBackup keeps one copy for each of the last days in dir. It does nothing
// when today's copy is already there, and it removes only copies it named.
func (d *DB) DailyBackup(dir string, now time.Time, days int) error {
	today := filepath.Join(dir, "daily-"+now.Format(time.DateOnly)+".db")
	if hasContent(today) {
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
