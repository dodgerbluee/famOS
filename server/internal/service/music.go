package service

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

// MusicServer is one household's connection to one Music Assistant server,
// configured from the Settings page rather than the environment and scoped to
// the family whose member added it. Token is the raw bearer secret; callers
// that echo a server back to a browser must mask it first.
type MusicServer struct {
	ID              string        `json:"id"`
	FamilyID        string        `json:"familyId"`
	Name            string        `json:"name"`
	URL             string        `json:"url"`
	Token           string        `json:"token"`
	Enabled         bool          `json:"enabled"`
	Players         []MusicPlayer `json:"players"`
	LibraryRevision int64         `json:"-"`
}

func (s *MusicServer) LibraryID() string {
	return s.ID + "." + strconv.FormatInt(s.LibraryRevision, 10)
}

// MusicPlayer is one speaker a family allowed through the checkbox list after
// testing the connection. PlayerID is Music Assistant's own id; exactly one
// player per server is the default (the first when none was picked).
type MusicPlayer struct {
	ID        string `json:"id"`
	ServerID  string `json:"serverId"`
	PlayerID  string `json:"playerId"`
	Name      string `json:"name"`
	IsDefault bool   `json:"isDefault"`
}

// DiscoveredPlayer is one speaker found on a Music Assistant server during a
// connection test, offered to the Settings page as a checkbox.
type DiscoveredPlayer struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Available bool   `json:"available"`
}

// DefaultPlayerID is the speaker implied when a request names none: the one
// flagged default, or the first allowed speaker when nobody was flagged. An
// empty result means the server has no usable speaker yet.
func (s *MusicServer) DefaultPlayerID() string {
	for _, p := range s.Players {
		if p.IsDefault {
			return p.PlayerID
		}
	}
	if len(s.Players) > 0 {
		return s.Players[0].PlayerID
	}
	return ""
}

// MusicService owns the music_servers and music_players tables: the CRUD the
// Settings > Integrations > Music page drives, the per-family lookup the
// playback routes resolve against, and the connection test that discovers
// speakers for the checkbox list.
type MusicService struct {
	db *db.DB
}

func NewMusicService(database *db.DB) *MusicService {
	return &MusicService{db: database}
}

const musicServerColumns = `SELECT id, family_id, name, url, token, enabled, library_revision FROM music_servers`

func (s *MusicService) scanServer(scan func(...any) error) (*MusicServer, error) {
	var server MusicServer
	if err := scan(&server.ID, &server.FamilyID, &server.Name, &server.URL, s.db.Secret(&server.Token), &server.Enabled, &server.LibraryRevision); err != nil {
		return nil, err
	}
	return &server, nil
}

func (s *MusicService) players(serverID string) ([]MusicPlayer, error) {
	rows, err := s.db.Query(
		`SELECT id, server_id, player_id, name, is_default FROM music_players WHERE server_id = ? ORDER BY is_default DESC, name, created_at`,
		serverID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	players := []MusicPlayer{}
	for rows.Next() {
		var p MusicPlayer
		if err := rows.Scan(&p.ID, &p.ServerID, &p.PlayerID, &p.Name, &p.IsDefault); err != nil {
			return nil, err
		}
		players = append(players, p)
	}
	return players, rows.Err()
}

func (s *MusicService) withPlayers(server *MusicServer) (*MusicServer, error) {
	players, err := s.players(server.ID)
	if err != nil {
		return nil, err
	}
	server.Players = players
	return server, nil
}

// ListServers returns every server the family added, enabled or not, each
// with its allowed players. The servers are collected and the cursor closed
// before any player lookup runs: the connection pool is a single connection, so
// opening the players query while the servers cursor is still open would wait
// forever for a connection the cursor is holding.
func (s *MusicService) ListServers(familyID string) ([]MusicServer, error) {
	rows, err := s.db.Query(musicServerColumns+` WHERE family_id = ? ORDER BY created_at`, familyID)
	if err != nil {
		return nil, err
	}

	servers := []MusicServer{}
	for rows.Next() {
		server, err := s.scanServer(rows.Scan)
		if err != nil {
			rows.Close()
			return nil, err
		}
		servers = append(servers, *server)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	for i := range servers {
		players, err := s.players(servers[i].ID)
		if err != nil {
			return nil, err
		}
		servers[i].Players = players
	}
	return servers, nil
}

// GetServer fetches one server by id within the family, so one family can
// never read or touch another family's server by guessing ids.
func (s *MusicService) GetServer(id, familyID string) (*MusicServer, error) {
	server, err := s.scanServer(s.db.QueryRow(musicServerColumns+` WHERE id = ? AND family_id = ?`, id, familyID).Scan)
	if err != nil {
		return nil, err
	}
	return s.withPlayers(server)
}

// ServerForFamily resolves the server the family's playback routes use: the
// first enabled entry. sql.ErrNoRows means the family has added no music
// integration (or disabled every entry), which leaves music switched off.
func (s *MusicService) ServerForFamily(familyID string) (*MusicServer, error) {
	if familyID == "" {
		return nil, sql.ErrNoRows
	}
	server, err := s.scanServer(s.db.QueryRow(musicServerColumns+` WHERE family_id = ? AND enabled = 1 ORDER BY created_at, rowid LIMIT 1`, familyID).Scan)
	if err != nil {
		return nil, err
	}
	return s.withPlayers(server)
}

// CreateServer adds a server for the family. The URL is validated and
// canonicalised before it is stored, so a saved entry is always one the
// playback routes can build a client from. An empty token is allowed: the
// entry sits configured-but-off until the key arrives.
func (s *MusicService) CreateServer(familyID, name, rawURL, token string) (*MusicServer, error) {
	if familyID == "" {
		return nil, errors.New("family is required")
	}
	normalized, err := normalizeMusicAssistantOrigin(rawURL)
	if err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		name = "Music Assistant"
	}

	server := &MusicServer{
		ID:       uuid.NewString(),
		FamilyID: familyID,
		Name:     name,
		URL:      normalized,
		Token:    strings.TrimSpace(token),
		Enabled:  true,
		// A brand new server has no speakers yet, and the settings screen maps
		// over the list: leave it nil and the field marshals to null.
		Players: []MusicPlayer{},
	}
	if _, err := s.db.Exec(
		`INSERT INTO music_servers (id, family_id, name, url, token) VALUES (?, ?, ?, ?, ?)`,
		server.ID, server.FamilyID, server.Name, server.URL, s.db.Seal(server.Token),
	); err != nil {
		return nil, err
	}
	return server, nil
}

// UpdateServer changes a server within the family. Empty name/url and the
// sentinel token are left-unchanged signals (the browser echoes a masked
// token back); setEnabled applies enabled.
func (s *MusicService) UpdateServer(id, familyID, name, rawURL, token string, setEnabled, enabled bool) (*MusicServer, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	current, err := s.scanServer(tx.QueryRow(musicServerColumns+` WHERE id = ? AND family_id = ?`, id, familyID).Scan)
	if err != nil {
		return nil, err
	}

	if name = strings.TrimSpace(name); name != "" {
		current.Name = name
	}
	if strings.TrimSpace(rawURL) != "" {
		normalized, err := normalizeMusicAssistantOrigin(rawURL)
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(token) == "" {
			if err := CheckKeptKey(current.Token, current.URL, normalized); err != nil {
				return nil, err
			}
		}
		current.URL = normalized
	}
	if token = strings.TrimSpace(token); token != "" {
		current.Token = token
	}
	if setEnabled {
		current.Enabled = enabled
	}

	for _, table := range []string{"music_album_overrides", "music_hidden_playlists"} {
		if _, err := tx.Exec(`DELETE FROM `+table+` WHERE server_id IN
			(SELECT id FROM music_servers WHERE id = ? AND family_id = ? AND url <> ?)`, id, familyID, current.URL); err != nil {
			return nil, err
		}
	}
	if err := tx.QueryRow(`UPDATE music_servers SET name = ?, library_revision = library_revision + (url <> ?), url = ?, token = ?, enabled = ?
		WHERE id = ? AND family_id = ? RETURNING library_revision`, current.Name, current.URL, current.URL, s.db.Seal(current.Token), current.Enabled, id, familyID).Scan(&current.LibraryRevision); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return s.withPlayers(current)
}

func (s *MusicService) DeleteServer(id, familyID string) error {
	result, err := s.db.Exec(`DELETE FROM music_servers WHERE id = ? AND family_id = ?`, id, familyID)
	if err != nil {
		return err
	}
	if n, _ := result.RowsAffected(); n == 0 {
		return sql.ErrNoRows
	}
	// music_players cascades through the foreign key; this keeps the delete
	// correct even on a connection that did not apply the pragma.
	return s.clearPlayers(id)
}

func (s *MusicService) clearPlayers(serverID string) error {
	_, err := s.db.Exec(`DELETE FROM music_players WHERE server_id = ?`, serverID)
	return err
}

// SetPlayers replaces the family's allowlisted speakers for one server in a
// single transaction, so the checkbox list a test produced lands whole: a
// half-written list could otherwise leave the family driving a speaker nobody
// ticked. The first entry becomes the default when none was flagged.
func (s *MusicService) SetPlayers(id, familyID string, players []MusicPlayer) error {
	if _, err := s.GetServer(id, familyID); err != nil {
		return err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(`DELETE FROM music_players WHERE server_id = ?`, id); err != nil {
		return err
	}

	// Deduplicate and clean first, so the default fallback below lands on the
	// first entry the family actually keeps rather than on an empty row that
	// happens to lead the request.
	type keptPlayer struct {
		playerID, name string
		isDefault      bool
	}
	var kept []keptPlayer
	seen := map[string]bool{}
	hasDefault := false
	for _, p := range players {
		playerID := strings.TrimSpace(p.PlayerID)
		if playerID == "" || seen[playerID] {
			continue
		}
		seen[playerID] = true

		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = playerID
		}
		hasDefault = hasDefault || p.IsDefault
		kept = append(kept, keptPlayer{playerID: playerID, name: name, isDefault: p.IsDefault})
	}
	// The first kept entry becomes the default when nothing was flagged, so
	// the family always has a speaker implied by a bare request.
	if !hasDefault && len(kept) > 0 {
		kept[0].isDefault = true
	}

	for _, p := range kept {
		if _, err := tx.Exec(
			`INSERT INTO music_players (id, server_id, player_id, name, is_default) VALUES (?, ?, ?, ?, ?)`,
			uuid.NewString(), id, p.playerID, p.name, p.isDefault,
		); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// maDiscoveredPlayer mirrors the fields players/all reports for each speaker.
// Available is a pointer because older Music Assistant builds omit it, and
// "unknown" must not read as "off" in a checkbox list.
type maDiscoveredPlayer struct {
	PlayerID  string `json:"player_id"`
	Name      string `json:"name"`
	Available *bool  `json:"available"`
}

// TestConfig checks a not-yet-saved URL/token pair and returns the speakers
// the Settings page turns into checkboxes. Music Assistant refuses a command
// name it has not registered with HTTP 400, so discovery has to ask by its real
// name: players/all is the command that lists every speaker it knows.
func (s *MusicService) TestConfig(ctx context.Context, rawURL, token string) ([]DiscoveredPlayer, error) {
	client, err := NewMusicAssistantClient(rawURL, token)
	if err != nil {
		return nil, err
	}
	return listDiscoveredPlayers(ctx, client)
}

// TestServer runs the same discovery against a stored server.
func (s *MusicService) TestServer(ctx context.Context, id, familyID string) ([]DiscoveredPlayer, error) {
	server, err := s.GetServer(id, familyID)
	if err != nil {
		return nil, err
	}
	client, err := NewMusicAssistantClient(server.URL, server.Token)
	if err != nil {
		return nil, err
	}
	return listDiscoveredPlayers(ctx, client)
}

func listDiscoveredPlayers(ctx context.Context, client *MusicAssistantClient) ([]DiscoveredPlayer, error) {
	// One command, by its real name. Retrying a second guessed name would only
	// be a second refusal in front of the user, and the message below already
	// says what a refusal means.
	var upstream []maDiscoveredPlayer
	if err := client.Call(ctx, "players/all", nil, &upstream); err != nil {
		return nil, err
	}

	players := make([]DiscoveredPlayer, 0, len(upstream))
	for _, p := range upstream {
		id := strings.TrimSpace(p.PlayerID)
		if id == "" {
			continue
		}
		name := strings.TrimSpace(p.Name)
		if name == "" {
			name = id
		}
		available := true
		if p.Available != nil {
			available = *p.Available
		}
		players = append(players, DiscoveredPlayer{ID: id, Name: name, Available: available})
	}
	return players, nil
}
