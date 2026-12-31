package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
	"time"

	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/config"
	"github.com/sandershome/server/internal/db"
)

const usage = `usage: sandershome [command]

  (none)                      run the server
  backup [file]               copy the database, also while the server runs
  reset-password <username>   give a person a new password, and sign them out everywhere`

// runCommand handles the commands, which are safe while the server is running.
func runCommand(cfg *config.Config, args []string) error {
	var work func(*db.DB) error
	switch {
	case args[0] == "backup" && len(args) <= 2:
		path := filepath.Join(filepath.Dir(cfg.DatabasePath), "backups", time.Now().Format("sandershome-20060102-150405.db"))
		if len(args) == 2 {
			path = args[1]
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
	if err := becomeOwner(filepath.Dir(cfg.DatabasePath)); err != nil {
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
// the server cannot open.
func becomeOwner(folder string) error {
	info, err := os.Stat(folder)
	if err != nil {
		return err
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if os.Geteuid() != 0 || !ok || owner.Uid == 0 {
		return nil
	}
	if err := syscall.Setgroups([]int{int(owner.Gid)}); err != nil {
		return err
	}
	if err := syscall.Setgid(int(owner.Gid)); err != nil {
		return err
	}
	return syscall.Setuid(int(owner.Uid))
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
