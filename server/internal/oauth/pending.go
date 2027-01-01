package oauth

import (
	"database/sql"
	"errors"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
)

// Whoever signs in for the first time with a username that exists here types its
// password once to connect the two. What waits for that password is kept here, for the
// one browser that signed in: a link that carried it could be sent to someone else,
// whose password would then let the sender into their account.

// ErrPendingGone says that a connection cannot be finished any more.
var ErrPendingGone = errors.New("this took too long, or the account changed in the meantime. Start again from the sign-in page")

type PendingLink struct {
	MemberID     string
	Username     string
	PasswordHash string
	ProviderName string
	Issuer       string

	oauthID       string
	accessChanges int64
}

// CreatePending keeps a connection for ten minutes and returns what its browser shows
// to finish it. A newer sign-in by the same person replaces an earlier one.
func CreatePending(database *db.DB, member *LinkRequiredError, identity Identity) (token string, err error) {
	if token, err = RandomHex(32); err != nil {
		return "", err
	}
	tx, err := database.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM oauth_pending_links WHERE created_at <= datetime('now', '-10 minutes') OR (issuer = ? AND oauth_id = ?)`, identity.Issuer, identity.Subject); err != nil {
		return "", err
	}
	if _, err := tx.Exec(`INSERT INTO oauth_pending_links (token_hash, member_id, username, access_changes, provider_name, issuer, oauth_id, replaces)
		SELECT ?, id, username, access_changes, ?, ?, ?, oauth_issuer || ' ' || COALESCE(oauth_provider_id, '') FROM family_members WHERE id = ?`,
		auth.HashSecret(token), identity.Provider, identity.Issuer, identity.Subject, member.MemberID); err != nil {
		return "", err
	}
	return token, tx.Commit()
}

type queryer interface {
	QueryRow(query string, args ...any) *sql.Row
}

// FindPending finds a connection that can still be finished: nobody changed the
// account since, or connected it to something else.
func FindPending(database queryer, token string) (*PendingLink, error) {
	if token == "" {
		return nil, ErrPendingGone
	}
	var p PendingLink
	err := database.QueryRow(`
		SELECT m.id, m.username, m.password_hash, l.provider_name, l.issuer, l.oauth_id, l.access_changes
		FROM oauth_pending_links l JOIN family_members m ON m.id = l.member_id AND m.username = l.username AND m.access_changes = l.access_changes
		WHERE l.token_hash = ? AND l.created_at > datetime('now', '-10 minutes')
			AND NOT m.disabled AND COALESCE(m.password_hash, '') != '' AND m.oauth_issuer || ' ' || COALESCE(m.oauth_provider_id, '') = l.replaces`, auth.HashSecret(token)).
		Scan(&p.MemberID, &p.Username, &p.PasswordHash, &p.ProviderName, &p.Issuer, &p.oauthID, &p.accessChanges)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrPendingGone
	}
	return &p, err
}

// FinishPending connects the account once its password was checked. It works once.
func FinishPending(database *db.DB, token string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	p, err := FindPending(tx, token)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM oauth_pending_links WHERE member_id = ?`, p.MemberID); err != nil {
		return err
	}
	if _, err := tx.Exec(`UPDATE family_members SET oauth_provider = ?, oauth_issuer = ?, oauth_provider_id = ? WHERE id = ?`,
		p.ProviderName, p.Issuer, p.oauthID, p.MemberID); db.IsDuplicate(err) {
		return ErrPendingGone // Someone else connected it meanwhile.
	} else if err != nil {
		return err
	}
	return tx.Commit()
}

// CancelPending forgets a connection.
func CancelPending(database *db.DB, token string) error {
	_, err := database.Exec(`DELETE FROM oauth_pending_links WHERE token_hash = ?`, auth.HashSecret(token))
	return err
}
