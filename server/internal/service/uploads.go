package service

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
)

// UploadsDir is where uploaded photos are kept.
func UploadsDir(dataDir string) string { return filepath.Join(dataDir, "uploads") }

const (
	// A new photo is often uploaded before the form that uses it is saved.
	uploadGrace = 24 * time.Hour
	// Longer than the daily database copies are kept, so an older copy that is
	// put back finds its photos again.
	removedFor = 30 * 24 * time.Hour
)

var uploadName = regexp.MustCompile(`[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:jpg|png|webp|gif)`)

// TidyUploads sets aside photos that nothing shows any more and deletes them a
// month later. A photo that is in use again comes back.
func TidyUploads(ctx context.Context, database *db.DB, dir string, now time.Time) error {
	removed := filepath.Join(dir, "removed")
	used, err := usedUploads(ctx, database)
	if err != nil {
		return err
	}
	kept, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	for _, file := range kept {
		info, err := file.Info()
		if err != nil || file.IsDir() || now.Sub(info.ModTime()) < uploadGrace {
			continue
		}
		name := file.Name()
		if strings.HasPrefix(name, ".upload-") { // an upload that broke off
			_ = os.Remove(filepath.Join(dir, name))
			continue
		}
		if uploadName.FindString(name) != name || used[name] {
			continue
		}
		if err := os.MkdirAll(removed, 0o755); err != nil {
			return err
		}
		target := filepath.Join(removed, name)
		if err := os.Rename(filepath.Join(dir, name), target); err != nil {
			return err
		}
		_ = os.Chtimes(target, now, now)
		logs.Infof("photo %s is no longer used and will be deleted in 30 days", name)
	}
	aside, err := os.ReadDir(removed)
	if err != nil {
		return nil // Nothing was ever set aside.
	}
	for _, file := range aside {
		name := file.Name()
		info, err := file.Info()
		if err != nil || uploadName.FindString(name) != name {
			continue
		}
		if used[name] {
			if err := os.Rename(filepath.Join(removed, name), filepath.Join(dir, name)); err != nil {
				return err
			}
		} else if now.Sub(info.ModTime()) > removedFor {
			_ = os.Remove(filepath.Join(removed, name))
		}
	}
	return nil
}

// usedUploads looks through every text column. A list of the columns that hold
// photos would lose pictures as soon as someone forgot to add a new one.
func usedUploads(ctx context.Context, database *db.DB) (map[string]bool, error) {
	columns, err := readStrings(ctx, database, `SELECT format('SELECT "%w" FROM "%w" WHERE instr("%w", ''/api/uploads/'') > 0', c.name, t.name, c.name)
		FROM sqlite_master t JOIN pragma_table_info(t.name) c WHERE t.type = 'table' AND t.name NOT LIKE 'sqlite_%'`)
	if err != nil {
		return nil, err
	}
	used := map[string]bool{}
	for _, query := range columns {
		values, err := readStrings(ctx, database, query)
		if err != nil {
			return nil, fmt.Errorf("look for photos: %w", err)
		}
		for _, value := range values {
			for _, name := range uploadName.FindAllString(value, -1) {
				used[name] = true
			}
		}
	}
	return used, nil
}

func readStrings(ctx context.Context, database *db.DB, query string) ([]string, error) {
	rows, err := database.QueryContext(ctx, query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var values []string
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, rows.Err()
}
