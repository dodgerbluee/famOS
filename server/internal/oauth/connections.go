package oauth

import (
	"database/sql"
	"errors"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

// EnvironmentID is the provider set with OAUTH_* on the server. It has no row, so its
// connections have no provider_id.
const EnvironmentID = "environment"

var (
	// ErrChanged means that the account or the provider is not what it was when the
	// connection was begun.
	ErrChanged = errors.New("this account or the sign-in service changed in the meantime")
	// ErrSomeoneElses means that another account has this sign-in.
	ErrSomeoneElses = errors.New("that sign-in already belongs to someone else in Horizon")
)

// Connection is one provider that someone can sign in with, as Settings and Admin show it.
type Connection struct {
	Provider     string `json:"provider"`
	ProviderName string `json:"providerName"`
	// Enabled is off while an admin has the provider turned off.
	Enabled bool `json:"enabled"`
	// ConnectedAt is missing when it was connected before that was recorded.
	ConnectedAt *string `json:"connectedAt"`
	LastUsedAt  *string `json:"lastUsedAt"`
	// Works says that it lets them in right now.
	Works bool `json:"-"`
}

type queryer interface {
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

// providerAddress is SameIssuer of the address of provider p.
const providerAddress = `RTRIM(TRIM(p.issuer_url), '/')`

func providerRow(id string) any {
	if id == EnvironmentID {
		return nil
	}
	return id
}

// Connections has those of everyone by their ID, or of one person, in the order in which
// the providers were added. One made at an earlier address of its provider is left out.
func (r *Registry) Connections(q queryer, memberID string) (map[string][]Connection, error) {
	environment := r.ByID(EnvironmentID)
	var issuer string
	if environment != nil {
		issuer = environment.Identity("").Issuer
	}
	rows, err := q.Query(`SELECT c.member_id, COALESCE(p.id, ''), COALESCE(p.display_name, ''), COALESCE(p.enabled, 1), c.connected_at, c.last_used_at
		FROM oauth_connections c LEFT JOIN oauth_providers p ON p.id = c.provider_id
		WHERE (?1 = '' OR c.member_id = ?1) AND c.issuer = CASE WHEN c.provider_id IS NULL THEN ?2 ELSE `+providerAddress+` END
		ORDER BY p.id IS NULL, p.created_at, p.rowid`, memberID, issuer)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := map[string][]Connection{}
	for rows.Next() {
		var member string
		var c Connection
		if err := rows.Scan(&member, &c.Provider, &c.ProviderName, &c.Enabled, &c.ConnectedAt, &c.LastUsedAt); err != nil {
			return nil, err
		}
		if c.Provider == "" {
			c.Provider, c.ProviderName = EnvironmentID, environment.DisplayName()
		}
		c.Works = r.ByID(c.Provider) != nil
		found[member] = append(found[member], c)
	}
	return found, rows.Err()
}

// Connected counts who is connected to a provider, and who of them has neither a
// password nor another provider that lets them in.
func (r *Registry) Connected(q queryer) (people, stranded map[string]int, err error) {
	connections, err := r.Connections(q, "")
	if err != nil {
		return nil, nil, err
	}
	people, stranded = map[string]int{}, map[string]int{}
	for member, theirs := range connections {
		var hasPassword bool
		if err := q.QueryRow(`SELECT COALESCE(password_hash, '') != '' FROM family_members WHERE id = ?`, member).Scan(&hasPassword); err != nil {
			return nil, nil, err
		}
		for _, c := range theirs {
			people[c.Provider]++
			if !hasPassword && !worksWithout(theirs, c.Provider) {
				stranded[c.Provider]++
			}
		}
	}
	return people, stranded, nil
}

func worksWithout(connections []Connection, provider string) bool {
	for _, c := range connections {
		if c.Provider != provider && c.Works {
			return true
		}
	}
	return false
}

// OnlyWayIn says whether someone would be locked out without this provider.
func (r *Registry) OnlyWayIn(q queryer, memberID, provider string) (bool, error) {
	var hasPassword bool
	if err := q.QueryRow(`SELECT COALESCE(password_hash, '') != '' FROM family_members WHERE id = ?`, memberID).Scan(&hasPassword); err != nil || hasPassword {
		return false, err
	}
	connections, err := r.Connections(q, memberID)
	if err != nil || worksWithout(connections[memberID], provider) {
		return false, err
	}
	for _, c := range connections[memberID] {
		if c.Provider == provider {
			return true, nil
		}
	}
	return false, nil
}

// Connect ties a person at a provider to an account, in place of an earlier one at the
// same provider. It does so only while nobody changed the password, role or enabled
// state of the account since accessChanges was read, and while the provider is still
// there, on and at the same address.
func Connect(database *db.DB, memberID string, identity Identity, accessChanges int64) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := connect(tx, memberID, identity, accessChanges, false); err != nil {
		return err
	}
	return tx.Commit()
}

func connect(tx *sql.Tx, memberID string, identity Identity, accessChanges int64, signingIn bool) error {
	var same bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM family_members WHERE id = ? AND access_changes = ? AND NOT disabled)`, memberID, accessChanges).Scan(&same); err != nil {
		return err
	}
	if !same {
		return ErrChanged
	}
	if _, err := Disconnect(tx, memberID, identity.ProviderID); err != nil {
		return err
	}
	if err := insertConnection(tx, memberID, identity, signingIn); err != nil {
		if db.IsDuplicate(err) {
			return ErrSomeoneElses
		}
		return err
	}
	return nil
}

func insertConnection(tx execer, memberID string, identity Identity, signingIn bool) error {
	now := time.Now().UTC().Format(time.RFC3339)
	var used any
	if signingIn {
		used = now
	}
	result, err := tx.Exec(`INSERT INTO oauth_connections (id, member_id, provider_id, issuer, subject, connected_at, last_used_at)
		SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
		WHERE ?3 IS NULL OR EXISTS (SELECT 1 FROM oauth_providers p WHERE p.id = ?3 AND p.enabled AND `+providerAddress+` = ?4)`,
		uuid.New().String(), memberID, providerRow(identity.ProviderID), identity.Issuer, identity.Subject, now, used)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count == 1 {
		return err
	}
	return ErrChanged
}

// connectedAs is who an account is at the provider of identity, at its current address.
func connectedAs(q queryer, memberID string, identity Identity) (subject string, err error) {
	err = q.QueryRow(`SELECT subject FROM oauth_connections WHERE member_id = ? AND provider_id IS ? AND issuer = ?`,
		memberID, providerRow(identity.ProviderID), identity.Issuer).Scan(&subject)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	return subject, err
}

// Disconnect takes one provider off an account, and says whether it was connected.
func Disconnect(tx execer, memberID, provider string) (bool, error) {
	result, err := tx.Exec(`DELETE FROM oauth_connections WHERE member_id = ? AND provider_id IS ?`, memberID, providerRow(provider))
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count > 0, err
}

// EndUnfinished ends every sign-in and connection with a provider that is under way, when
// the provider goes, is turned off or moves.
func EndUnfinished(tx execer, provider string) error {
	for _, statement := range []string{
		`DELETE FROM oauth_states WHERE provider_id = ?`,
		`DELETE FROM oauth_pending_links WHERE provider_id = ?`,
	} {
		if _, err := tx.Exec(statement, provider); err != nil {
			return err
		}
	}
	return nil
}

// RemoveProvider deletes a provider with every connection to it and every sign-in or
// connection with it that is not finished. It returns how many connections there were.
func RemoveProvider(tx execer, id string) (connections int64, found bool, err error) {
	result, err := tx.Exec(`DELETE FROM oauth_connections WHERE provider_id = ?`, id)
	if err != nil {
		return 0, false, err
	}
	if connections, err = result.RowsAffected(); err != nil {
		return 0, false, err
	}
	if err := EndUnfinished(tx, id); err != nil {
		return 0, false, err
	}
	if result, err = tx.Exec(`DELETE FROM oauth_providers WHERE id = ?`, id); err != nil {
		return 0, false, err
	}
	count, err := result.RowsAffected()
	return connections, count == 1, err
}
