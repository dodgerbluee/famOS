package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

const usage = `usage: famos [command]

  (none)                      run the server
  backup [file]               copy the database, also while the server runs
  reset-password <username>   give a person a new password, and sign them out everywhere`

// runCommand handles the commands, which are safe while the server is running.
func runCommand(cfg *config.Config, args []string) error {
	var work func(*db.DB) error
	copyTo := ""
	switch {
	case args[0] == "backup" && len(args) <= 2:
		path := filepath.Join(filepath.Dir(cfg.DatabasePath), "backups", time.Now().Format("famos-20060102-150405.db"))
		if len(args) == 2 {
			path = args[1]
			copyTo = path
		}
		work = func(database *db.DB) error {
			if err := database.Backup(path); err != nil {
				return fmt.Errorf("backup failed: %w", err)
			}
			fmt.Println(path)
			return nil
		}
	case args[0] == "reset-password" && len(args) == 2:
		work = func(database *db.DB) error { return resetPassword(database, args[1]) }
	default:
		return errors.New(usage)
	}

	if _, err := os.Stat(cfg.DatabasePath); err != nil {
		return fmt.Errorf("there is no database yet: %w", err)
	}
	if copyTo != "" && !ownerCanWrite(cfg.DatabasePath, filepath.Dir(copyTo)) {
		// Only root may write there, such as another folder mounted for copies.
		defer returnToOwner(cfg.DatabasePath)
	} else if err := becomeOwner(cfg.DatabasePath); err != nil {
		return err
	}
	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		return err
	}
	defer database.Close()
	return work(database)
}

// becomeOwner keeps "docker exec", which runs as root, from leaving files that
// the server cannot open. The database belongs to the user the server runs as, but the
// folder around it can belong to someone else.
func becomeOwner(database string) error {
	info, err := os.Stat(database)
	if err != nil {
		return err
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if os.Geteuid() != 0 || !ok || owner.Uid == 0 {
		return nil
	}
	// Only the server's user can read the key. When that is not who owns the database,
	// neither can open both, so the server runs as root and so does this.
	if key, err := os.Stat(filepath.Join(filepath.Dir(database), "encryption-key")); err == nil {
		if reader, ok := key.Sys().(*syscall.Stat_t); ok && reader.Uid != owner.Uid {
			return nil
		}
	}
	if err := syscall.Setgroups([]int{int(owner.Gid)}); errors.Is(err, syscall.EPERM) {
		return nil // This container may not change user, so the server did not either.
	} else if err != nil {
		return err
	}
	if err := syscall.Setgid(int(owner.Gid)); err != nil {
		return err
	}
	return syscall.Setuid(int(owner.Uid))
}

// ownerCanWrite says whether whoever owns the database may add files to a folder.
func ownerCanWrite(database, folder string) bool {
	owner, ownerErr := os.Stat(database)
	target, targetErr := os.Stat(folder)
	if ownerErr != nil || targetErr != nil {
		return true // Making the folder, or saying what is wrong, is up to the copy.
	}
	from, ok := owner.Sys().(*syscall.Stat_t)
	to, alsoOK := target.Sys().(*syscall.Stat_t)
	if !ok || !alsoOK || os.Geteuid() != 0 {
		return true
	}
	return mayWrite(from, to, target.Mode().Perm())
}

func mayWrite(user, folder *syscall.Stat_t, mode os.FileMode) bool {
	switch {
	case user.Uid == folder.Uid:
		return mode&0o200 != 0
	case user.Gid == folder.Gid:
		return mode&0o020 != 0
	default:
		return mode&0o002 != 0
	}
}

// returnToOwner hands over what opening the database as root may have added.
func returnToOwner(database string) {
	info, err := os.Stat(database)
	if err != nil {
		return
	}
	if owner, ok := info.Sys().(*syscall.Stat_t); ok {
		for _, path := range []string{database, database + "-wal", database + "-shm", filepath.Join(filepath.Dir(database), "encryption-key")} {
			_ = os.Lchown(path, int(owner.Uid), int(owner.Gid))
		}
	}
}

func resetPassword(database *db.DB, username string) error {
	password, err := auth.RandomToken(8)
	if err != nil {
		return err
	}
	if err := auth.ResetPassword(database, username, password); err != nil {
		return err
	}
	fmt.Printf("New password for %s: %s\nThey are signed out everywhere. Choose another under Settings > Account.\n", username, password)
	return nil
}
