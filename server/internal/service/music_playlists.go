package service

import "context"

// HiddenPlaylists are the ones this family does not want to see.
func (s *MusicService) HiddenPlaylists(ctx context.Context, server *MusicServer) (map[string]bool, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT playlist_id FROM music_hidden_playlists JOIN music_servers ON id = server_id
		WHERE server_id = ? AND library_revision = ?`, server.ID, server.LibraryRevision)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	hidden := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		hidden[id] = true
	}
	return hidden, rows.Err()
}

func (s *MusicService) HidePlaylist(ctx context.Context, server *MusicServer, playlistID string, hidden bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := sameMusicLibrary(ctx, tx, server); err != nil {
		return err
	}
	query := `INSERT OR IGNORE INTO music_hidden_playlists(server_id, playlist_id) VALUES (?, ?)`
	if !hidden {
		query = `DELETE FROM music_hidden_playlists WHERE server_id = ? AND playlist_id = ?`
	}
	if _, err := tx.ExecContext(ctx, query, server.ID, playlistID); err != nil {
		return err
	}
	return tx.Commit()
}
