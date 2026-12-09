package auth

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"fmt"
	"log"
	"time"

	"github.com/google/uuid"
	"github.com/sandershome/server/internal/db"
	"golang.org/x/crypto/bcrypt"
)

type contextKey string

const userContextKey contextKey = "auth_user"

type UserInfo struct {
	MemberID    string
	FamilyID    string
	Name        string
	Role        string
	Color       string
	Username    string
	SessionID   string
	SessionType string
	Overrides   map[string]bool
}

func UserFromContext(ctx context.Context) *UserInfo {
	if u, ok := ctx.Value(userContextKey).(*UserInfo); ok {
		return u
	}
	return nil
}

func WithUser(ctx context.Context, u *UserInfo) context.Context {
	return context.WithValue(ctx, userContextKey, u)
}

func HashPassword(password string) (string, error) {
	hash, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", err
	}
	return string(hash), nil
}

func CheckPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func HashPin(pin string) (string, error) {
	return HashPassword(pin)
}

func CheckPin(hash, pin string) bool {
	return CheckPassword(hash, pin)
}

func GenerateToken(secret, memberID string) string {
	tokenBytes := make([]byte, 32)
	rand.Read(tokenBytes)
	raw := hex.EncodeToString(tokenBytes)

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(memberID + ":" + raw))
	sig := hex.EncodeToString(mac.Sum(nil))

	return memberID + ":" + raw + ":" + sig
}

func ValidateToken(secret, token string) (string, bool) {
	parts := splitToken(token)
	if parts == nil {
		return "", false
	}

	memberID, raw, sig := parts[0], parts[1], parts[2]

	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(memberID + ":" + raw))
	expected := hex.EncodeToString(mac.Sum(nil))

	if !hmac.Equal([]byte(sig), []byte(expected)) {
		return "", false
	}

	return memberID, true
}

func TokenHash(token string) string {
	parts := splitToken(token)
	if parts == nil {
		return ""
	}
	h := sha256.Sum256([]byte(parts[0] + ":" + parts[1]))
	return hex.EncodeToString(h[:])
}

func splitToken(token string) []string {
	var parts []string
	start := 0
	count := 0
	for i, c := range token {
		if c == ':' {
			parts = append(parts, token[start:i])
			start = i + 1
			count++
			if count == 2 {
				parts = append(parts, token[start:])
				return parts
			}
		}
	}
	return nil
}

func CreateSession(database *db.DB, secret, memberID, sessionType string) (string, error) {
	token := GenerateToken(secret, memberID)
	hash := TokenHash(token)

	expiry := 30 * 24 * time.Hour
	if sessionType == "kiosk" {
		expiry = 10 * 365 * 24 * time.Hour
	}

	id := uuid.New().String()
	now := time.Now()
	_, err := database.Exec(
		`INSERT INTO sessions (id, member_id, token_hash, session_type, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)`,
		id, memberID, hash, sessionType, now.Add(expiry), now,
	)
	if err != nil {
		return "", fmt.Errorf("create session: %w", err)
	}
	return token, nil
}

func ValidateSession(database *db.DB, secret, token string) (*UserInfo, error) {
	memberID, valid := ValidateToken(secret, token)
	if !valid {
		return nil, fmt.Errorf("invalid token signature")
	}

	hash := TokenHash(token)

	var sessionID, sessionType string
	var expiresAt time.Time
	var lastSeen sql.NullTime
	err := database.QueryRow(
		`SELECT id, session_type, expires_at, last_seen_at FROM sessions WHERE token_hash = ? AND member_id = ?`,
		hash, memberID,
	).Scan(&sessionID, &sessionType, &expiresAt, &lastSeen)
	if err != nil {
		return nil, fmt.Errorf("session not found")
	}
	if time.Now().After(expiresAt) {
		database.Exec(`DELETE FROM sessions WHERE token_hash = ?`, hash)
		return nil, fmt.Errorf("session expired")
	}

	// last_seen is only shown for kiosks. Writing it on every dashboard
	// request serialized SQLite and, with busy_timeout=10s, made page
	// switches wait on the lock.
	if sessionType == "kiosk" && (!lastSeen.Valid || time.Since(lastSeen.Time) >= 30*time.Second) {
		database.Exec(`UPDATE sessions SET last_seen_at = ? WHERE id = ?`, time.Now(), sessionID)
	}

	var name, role, familyID, color, username string
	err = database.QueryRow(
		`SELECT name, role, family_id, color, COALESCE(username, '') FROM family_members WHERE id = ?`,
		memberID,
	).Scan(&name, &role, &familyID, &color, &username)
	if err != nil {
		return nil, fmt.Errorf("member not found")
	}

	overrides := loadOverrides(database, memberID)

	return &UserInfo{
		MemberID:    memberID,
		FamilyID:    familyID,
		Name:        name,
		Role:        role,
		Color:       color,
		Username:    username,
		SessionID:   sessionID,
		SessionType: sessionType,
		Overrides:   overrides,
	}, nil
}

func SessionActive(database *db.DB, sessionID string) bool {
	var expiresAt time.Time
	err := database.QueryRow(`SELECT s.expires_at FROM sessions s
		JOIN family_members m ON m.id = s.member_id WHERE s.id = ?`, sessionID).Scan(&expiresAt)
	return err == nil && time.Now().Before(expiresAt)
}

func DeleteSession(database *db.DB, tokenHash string) {
	database.Exec(`DELETE FROM sessions WHERE token_hash = ?`, tokenHash)
}

func DeleteSessionsForMember(database *db.DB, memberID string) {
	database.Exec(`DELETE FROM sessions WHERE member_id = ?`, memberID)
}

func RandomToken(nBytes int) (string, error) {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

func HashSecret(secret string) string {
	h := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(h[:])
}

func CheckSecret(hash, secret string) bool {
	if hash == "" || secret == "" {
		return false
	}
	expected := HashSecret(secret)
	return hmac.Equal([]byte(hash), []byte(expected))
}

func CleanExpiredSessions(database *db.DB) {
	database.Exec(`DELETE FROM sessions WHERE expires_at < ?`, time.Now())
}

func loadOverrides(database *db.DB, memberID string) map[string]bool {
	overrides := make(map[string]bool)
	rows, err := database.Query(
		`SELECT permission, allowed FROM permission_overrides WHERE member_id = ?`, memberID,
	)
	if err != nil {
		return overrides
	}
	defer rows.Close()
	for rows.Next() {
		var perm string
		var allowed bool
		if rows.Scan(&perm, &allowed) == nil {
			overrides[perm] = allowed
		}
	}
	return overrides
}

func NeedsSetup(database *db.DB) bool {
	var count int
	err := database.QueryRow(`SELECT COUNT(*) FROM family_members WHERE role IN ('admin', 'parent', 'kid')`).Scan(&count)
	if err != nil {
		log.Printf("NeedsSetup: %v", err)
		// A locked or transient error must not look like first-run setup.
		return false
	}
	return count == 0
}

func FindMemberByUsername(database *db.DB, username string) (id, passwordHash, role string, err error) {
	err = database.QueryRow(
		`SELECT id, password_hash, role FROM family_members WHERE username = ?`, username,
	).Scan(&id, &passwordHash, &role)
	if err == sql.ErrNoRows {
		return "", "", "", fmt.Errorf("member not found")
	}
	return
}
