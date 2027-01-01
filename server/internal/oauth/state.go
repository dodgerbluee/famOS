package oauth

import (
	"database/sql"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

const stateTTL = 10 * time.Minute

type StoredState struct {
	CodeVerifier string
	Nonce        string
	RedirectURI  string
	// ProviderID and Issuer say where it was begun, and only that provider finishes it.
	ProviderID string
	Issuer     string
	// MemberID is who asked to connect this sign-in to their own account.
	MemberID string
	// SessionID is where they asked, and the only place where it can be finished.
	SessionID string
}

func CreateState(database *db.DB, state, codeVerifier, nonce, redirectURI string, provider Identity, memberID, sessionID string) error {
	_, err := database.Exec(
		`INSERT INTO oauth_states (id, state, code_verifier, nonce, redirect_uri, provider_id, issuer, member_id, session_id)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		uuid.New().String(), state, codeVerifier, nonce, redirectURI, provider.ProviderID, provider.Issuer, memberID, sessionID,
	)
	return err
}

func ConsumeState(database *db.DB, state string) (*StoredState, error) {
	cutoff := time.Now().UTC().Add(-stateTTL).Format("2006-01-02 15:04:05")
	var stored StoredState
	err := database.QueryRow(
		`DELETE FROM oauth_states
		 WHERE state = ? AND created_at > ?
		 RETURNING code_verifier, nonce, COALESCE(redirect_uri, ''), provider_id, issuer, member_id, session_id`,
		state, cutoff,
	).Scan(&stored.CodeVerifier, &stored.Nonce, &stored.RedirectURI, &stored.ProviderID, &stored.Issuer, &stored.MemberID, &stored.SessionID)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &stored, nil
}

func CleanExpiredStates(database *db.DB) {
	cutoff := time.Now().UTC().Add(-stateTTL).Format("2006-01-02 15:04:05")
	database.Exec(`DELETE FROM oauth_states WHERE created_at <= ?`, cutoff)
}
