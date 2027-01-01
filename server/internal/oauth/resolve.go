package oauth

import (
	"database/sql"
	"errors"
	"strings"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

var (
	ErrNoAccount     = errors.New("no account found for this identity")
	ErrNeedsSetup    = errors.New("complete household setup before using SSO")
	ErrOtherIdentity = errors.New("this account is already connected to another sign-in. Sign in with its password and disconnect that one under Settings > Account, or ask an admin for help")
	ErrPasswordFirst = errors.New("this account has no password yet, so it cannot be connected. Ask an admin to set one under Admin > Users, then sign in here again")
	ErrDisabled      = errors.New("this account is turned off. Ask an admin to turn it on")
	ErrUsernameTaken = errors.New("an account with this username already exists")
)

type LinkRequiredError struct {
	MemberID string
	Username string
}

func (e *LinkRequiredError) Error() string { return "link required" }

type Member struct {
	ID              string
	Name            string
	Role            string
	FamilyID        string
	Color           string
	Username        string
	PasswordHash    string
	OAuthProvider   string
	OAuthIssuer     string
	OAuthProviderID string
	Disabled        bool
}

func adultRolesClause() string {
	return `role IN ('admin', 'parent', 'kid')`
}

// Identity is who someone is at a provider. Issuer is the server that vouches for
// them, and Provider only what it is called here.
type Identity struct {
	Provider, Issuer, Subject string
}

// SameIssuer is an address however it was typed. Accounts are tied to it.
func SameIssuer(address string) string {
	return strings.TrimRight(strings.TrimSpace(address), "/")
}

func GetMemberByIdentity(database *db.DB, identity Identity) (*Member, error) {
	return scanMember(database.QueryRow(`
		SELECT id, name, role, family_id, color, COALESCE(username, ''), COALESCE(password_hash, ''),
		       COALESCE(oauth_provider, ''), oauth_issuer, COALESCE(oauth_provider_id, ''), disabled
		FROM family_members
		WHERE oauth_issuer = ? AND oauth_issuer != '' AND oauth_provider_id = ? AND `+adultRolesClause()+`
		ORDER BY oauth_provider = ? DESC, created_at LIMIT 1`,
		identity.Issuer, identity.Subject, identity.Provider))
}

func GetMemberByUsername(database *db.DB, username string) (*Member, error) {
	return scanMember(database.QueryRow(`
		SELECT id, name, role, family_id, color, COALESCE(username, ''), COALESCE(password_hash, ''),
		       COALESCE(oauth_provider, ''), oauth_issuer, COALESCE(oauth_provider_id, ''), disabled
		FROM family_members
		WHERE LOWER(username) = LOWER(?) AND `+adultRolesClause(),
		username))
}

type execer interface {
	Exec(query string, args ...any) (sql.Result, error)
}

// UnlinkMember takes single sign-on off an account.
func UnlinkMember(database execer, memberID string) error {
	_, err := database.Exec(`UPDATE family_members SET oauth_provider = '', oauth_issuer = '', oauth_provider_id = '' WHERE id = ?`, memberID)
	return err
}

// LinkUnchangedMember links only while nobody disconnected the account or changed its
// password, role or enabled state since accessChanges was read.
func LinkUnchangedMember(database *db.DB, memberID string, identity Identity, accessChanges int64) (bool, error) {
	result, err := database.Exec(
		`UPDATE family_members SET oauth_provider = ?, oauth_issuer = ?, oauth_provider_id = ? WHERE id = ? AND access_changes = ? AND NOT disabled`,
		identity.Provider, identity.Issuer, identity.Subject, memberID, accessChanges,
	)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count == 1, err
}

func CreateOAuthMember(database *db.DB, familyID string, user NormalizedUser, identity Identity) (*Member, error) {
	id := uuid.New().String()
	name := user.DisplayName
	if name == "" {
		name = user.Username
	}
	color := "#89b4fa"
	_, err := database.Exec(
		`INSERT INTO family_members (id, name, role, color, family_id, username, password_hash, oauth_provider, oauth_issuer, oauth_provider_id)
		 VALUES (?, ?, 'parent', ?, ?, ?, '', ?, ?, ?)`,
		id, name, color, familyID, user.Username, identity.Provider, identity.Issuer, identity.Subject,
	)
	if err != nil {
		return nil, err
	}
	return &Member{
		ID:              id,
		Name:            name,
		Role:            "parent",
		FamilyID:        familyID,
		Color:           color,
		Username:        user.Username,
		OAuthProvider:   identity.Provider,
		OAuthIssuer:     identity.Issuer,
		OAuthProviderID: identity.Subject,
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

// ResolveUser finds or makes the account of someone who signed in at a provider.
// configured says whether a provider with an address still exists.
func ResolveUser(database *db.DB, identity Identity, user NormalizedUser, autoRegister bool, configured func(issuer string) bool) (*Member, bool, error) {
	existing, err := GetMemberByIdentity(database, identity)
	if err != nil {
		return nil, false, err
	}
	if existing != nil {
		if existing.Disabled {
			return nil, false, ErrDisabled
		}
		return existing, false, nil
	}

	byUsername, err := GetMemberByUsername(database, user.Username)
	if err != nil {
		return nil, false, err
	}
	if byUsername != nil {
		if byUsername.Disabled {
			return nil, false, ErrDisabled
		}
		if byUsername.OAuthProviderID != "" && configured(byUsername.OAuthIssuer) {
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
		if strings.Contains(err.Error(), "UNIQUE") {
			return nil, false, ErrUsernameTaken
		}
		return nil, false, err
	}
	return created, true, nil
}

func scanMember(row *sql.Row) (*Member, error) {
	var m Member
	err := row.Scan(&m.ID, &m.Name, &m.Role, &m.FamilyID, &m.Color, &m.Username, &m.PasswordHash, &m.OAuthProvider, &m.OAuthIssuer, &m.OAuthProviderID, &m.Disabled)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}
