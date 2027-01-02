package service

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
)

var ErrMusicLibraryChanged = errors.New("music library changed")

type MusicAlbumOverride struct {
	Hidden       bool
	CoverVersion string
}

// AlbumOverrides reads just metadata; listing albums never pulls the image blobs.
func (s *MusicService) AlbumOverrides(ctx context.Context, server *MusicServer) (map[string]MusicAlbumOverride, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT album_id, hidden, cover_version FROM music_album_overrides JOIN music_servers ON id = server_id
		WHERE server_id = ? AND library_revision = ?`, server.ID, server.LibraryRevision)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]MusicAlbumOverride)
	for rows.Next() {
		var id string
		var override MusicAlbumOverride
		if err := rows.Scan(&id, &override.Hidden, &override.CoverVersion); err != nil {
			return nil, err
		}
		result[id] = override
	}
	return result, rows.Err()
}

// SaveAlbumOverride applies the visibility and cover edit atomically. Nil cover
// leaves it unchanged; an empty, non-nil cover restores the original artwork.
func (s *MusicService) SaveAlbumOverride(ctx context.Context, server *MusicServer, albumID string, hidden *bool, cover []byte) error {
	version := ""
	if len(cover) > 0 {
		hash := sha256.Sum256(cover)
		version = hex.EncodeToString(hash[:16])
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := sameMusicLibrary(ctx, tx, server); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO music_album_overrides(server_id, album_id, hidden, cover, cover_version)
		VALUES (?, ?, COALESCE(?, 0), ?, ?) ON CONFLICT(server_id, album_id) DO UPDATE SET hidden = COALESCE(?, hidden),
		cover = CASE WHEN ? THEN excluded.cover ELSE cover END,
		cover_version = CASE WHEN ? THEN excluded.cover_version ELSE cover_version END`,
		server.ID, albumID, hidden, cover, version, hidden, cover != nil, cover != nil); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM music_album_overrides WHERE server_id = ? AND album_id = ? AND hidden = 0 AND cover_version = ''`, server.ID, albumID); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MusicService) AlbumCover(ctx context.Context, server *MusicServer, albumID, version string, allowHidden bool) ([]byte, error) {
	var cover []byte
	err := s.db.QueryRowContext(ctx, `SELECT cover FROM music_album_overrides JOIN music_servers ON id = server_id
		WHERE server_id = ? AND library_revision = ? AND album_id = ?
		AND cover_version = ? AND cover_version <> '' AND (hidden = 0 OR ?)`, server.ID, server.LibraryRevision, albumID, version, allowHidden).Scan(&cover)
	return cover, err
}

// sameMusicLibrary refuses a change that was made for a music server the family
// no longer uses: its IDs mean something else on the new one.
func sameMusicLibrary(ctx context.Context, tx *sql.Tx, server *MusicServer) error {
	var activeID string
	var activeRevision int64
	err := tx.QueryRowContext(ctx, `SELECT id, library_revision FROM music_servers WHERE family_id = ? AND enabled = 1 ORDER BY created_at, rowid LIMIT 1`, server.FamilyID).Scan(&activeID, &activeRevision)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && (activeID != server.ID || activeRevision != server.LibraryRevision)) {
		return ErrMusicLibraryChanged
	}
	return err
}
