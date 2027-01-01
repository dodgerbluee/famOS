package oauth

import (
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

var (
	ErrNoAccount     = errors.New("no account found for this identity")
	ErrNeedsSetup    = errors.New("complete household setup before using SSO")
	ErrOtherIdentity = errors.New("the account with this username is already connected to someone else there. Ask an admin for help")
	ErrPasswordFirst = errors.New("this account has no password yet, so it cannot be connected. Ask an admin to set one under Admin > Users, then sign in here again")
	ErrDisabled      = errors.New("this account is turned off. Ask an admin to turn it on")
	ErrUsernameTaken = errors.New("an account with this username already exists and is not connected to this sign-in. Ask an admin for help")
)

type LinkRequiredError struct {
	MemberID string
	Username string
}

func (e *LinkRequiredError) Error() string { return "link required" }

type Member struct {
	ID           string
	Name         string
	Role         string
	FamilyID     string
	Color        string
	Username     string
	PasswordHash string
	Disabled     bool
}

func adultRolesClause() string {
	return `role IN ('admin', 'parent', 'kid')`
}

// Identity is who someone is at a provider. Issuer is the server that vouches for them.
type Identity struct {
	ProviderID, Issuer, Subject string
}

// SameIssuer is an address however it was typed. Connections are tied to it.
func SameIssuer(address string) string {
	return strings.TrimRight(strings.TrimSpace(address), "/")
}

const memberColumns = `m.id, m.name, m.role, m.family_id, m.color, COALESCE(m.username, ''), COALESCE(m.password_hash, ''), m.disabled`

// GetMemberByIdentity finds who is connected, while the provider is on and still at the
// address where they connected.
func GetMemberByIdentity(database *db.DB, identity Identity) (*Member, error) {
	return scanMember(database.QueryRow(`
		SELECT `+memberColumns+`
		FROM oauth_connections c JOIN family_members m ON m.id = c.member_id
		WHERE c.provider_id IS ? AND c.issuer = ? AND c.subject = ? AND m.`+adultRolesClause()+`
		AND (c.provider_id IS NULL OR EXISTS (SELECT 1 FROM oauth_providers p WHERE p.id = c.provider_id AND p.enabled AND `+providerAddress+` = c.issuer))`,
		providerRow(identity.ProviderID), identity.Issuer, identity.Subject))
}

func GetMemberByUsername(database *db.DB, username string) (*Member, error) {
	return scanMember(database.QueryRow(`
		SELECT `+memberColumns+` FROM family_members m
		WHERE LOWER(m.username) = LOWER(?) AND m.`+adultRolesClause(),
		username))
}

func CreateOAuthMember(database *db.DB, familyID string, user NormalizedUser, identity Identity) (*Member, error) {
	id := uuid.New().String()
	name := user.DisplayName
	if name == "" {
		name = user.Username
	}
	color := "#89b4fa"
	tx, err := database.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash) VALUES (?, ?, 'parent', ?, ?, ?, '')`,
		id, name, color, familyID, user.Username); err != nil {
		return nil, err
	}
	if err := insertConnection(tx, id, identity, true); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &Member{
		ID:       id,
		Name:     name,
		Role:     "parent",
		FamilyID: familyID,
		Color:    color,
		Username: user.Username,
	}, nil
}

func FirstFamilyID(database *db.DB) (string, error) {
	var id string
	err := database.QueryRow(`SELECT id FROM families LIMIT 1`).Scan(&id)
	if err == sql.ErrNoRows {
		return "", ErrNeedsSetup
	}
	return id, err
}

func ResolveUser(database *db.DB, identity Identity, user NormalizedUser, autoRegister bool) (*Member, bool, error) {
	existing, err := GetMemberByIdentity(database, identity)
	if err != nil {
		return nil, false, err
	}
	if existing != nil {
		if existing.Disabled {
			return nil, false, ErrDisabled
		}
		_, err := database.Exec(`UPDATE oauth_connections SET last_used_at = ? WHERE member_id = ? AND provider_id IS ?`,
			time.Now().UTC().Format(time.RFC3339), existing.ID, providerRow(identity.ProviderID))
		return existing, false, err
	}

	byUsername, err := GetMemberByUsername(database, user.Username)
	if err != nil {
		return nil, false, err
	}
	if byUsername != nil {
		if byUsername.Disabled {
			return nil, false, ErrDisabled
		}
		if other, err := connectedAs(database, byUsername.ID, identity); err != nil {
			return nil, false, err
		} else if other != "" {
			// Someone else can hold this username at the provider by now.
			return nil, false, ErrOtherIdentity
		}
		if byUsername.PasswordHash != "" {
			return nil, false, &LinkRequiredError{MemberID: byUsername.ID, Username: byUsername.Username}
		}
		// Anyone can pick a username at the provider, so it proves nothing by itself.
		return nil, false, ErrPasswordFirst
	}

	if !autoRegister {
		return nil, false, ErrNoAccount
	}

	familyID, err := FirstFamilyID(database)
	if err != nil {
		return nil, false, err
	}

	created, err := CreateOAuthMember(database, familyID, user, identity)
	if err != nil {
		if db.IsDuplicate(err) {
			return nil, false, ErrUsernameTaken
		}
		return nil, false, err
	}
	return created, true, nil
}

func scanMember(row *sql.Row) (*Member, error) {
	var m Member
	err := row.Scan(&m.ID, &m.Name, &m.Role, &m.FamilyID, &m.Color, &m.Username, &m.PasswordHash, &m.Disabled)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}
