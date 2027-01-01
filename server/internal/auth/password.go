package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
	"unicode/utf8"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"golang.org/x/crypto/argon2"
	"golang.org/x/crypto/bcrypt"
)

// MinPassword is how long a new password must be. Kids get a shorter minimum so
// they can type their own.
func MinPassword(role string) int {
	if role == "kid" {
		return 4
	}
	return 10
}

// CheckNewPassword applies when a password is chosen, never when signing in, so
// shorter ones from before keep working.
func CheckNewPassword(password, role string) error {
	if len(password) > 200 {
		return errors.New("a password can be at most 200 characters")
	}
	if least := MinPassword(role); utf8.RuneCountInString(password) < least {
		return fmt.Errorf("use at least %d characters for the password", least)
	}
	return nil
}

// Each password takes a processor and 19 MB for a while, on purpose, and the rest of
// the house still needs the server. So a few are worked on at once and a short queue waits.
const maxWaiting = 20

var (
	checks  = make(chan struct{}, 3)
	waiting atomic.Int32
)

// ErrBusy means that too many passwords are being checked already.
var ErrBusy = errors.New("Horizon is busy with other sign-ins. Try again in a moment")

// Busy says whether another password would be refused right now.
func Busy() bool { return waiting.Load() >= maxWaiting }

// takeTurn waits for a place. done gives it back.
func takeTurn() (done func(), err error) {
	if waiting.Add(1) > maxWaiting {
		waiting.Add(-1)
		return nil, ErrBusy
	}
	checks <- struct{}{}
	waiting.Add(-1)
	return func() { <-checks }, nil
}

// The smallest settings that OWASP advises, so that a Raspberry Pi keeps up.
const (
	argonMemory = 19 * 1024
	argonTime   = 2
	argonPrefix = "$argon2id$v=19$m=19456,t=2,p=1$"
)

func argonKey(password string, salt []byte) ([]byte, error) {
	done, err := takeTurn()
	if err != nil {
		return nil, err
	}
	defer done()
	return argon2.IDKey([]byte(password), salt, argonTime, argonMemory, 1, 32), nil
}

func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	key, err := argonKey(password, salt)
	if err != nil {
		return "", err
	}
	b64 := base64.RawStdEncoding.EncodeToString
	return argonPrefix + b64(salt) + "$" + b64(key), nil
}

// CheckPassword only returns an error when it could not look: see ErrBusy.
func CheckPassword(hash, password string) (bool, error) {
	encoded, isArgon := strings.CutPrefix(hash, argonPrefix)
	if !isArgon {
		done, err := takeTurn()
		if err != nil {
			return false, err
		}
		defer done()
		return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil, nil
	}
	salt64, key64, _ := strings.Cut(encoded, "$")
	salt, saltErr := base64.RawStdEncoding.DecodeString(salt64)
	key, keyErr := base64.RawStdEncoding.DecodeString(key64)
	if saltErr != nil || keyErr != nil || len(key) != 32 {
		return false, nil
	}
	typed, err := argonKey(password, salt)
	return err == nil && subtle.ConstantTimeCompare(key, typed) == 1, err
}

// UpdateHash stores a password that was just checked in today's format, when it is
// still in the one from before.
func UpdateHash(database *db.DB, memberID, hash, password string) error {
	if strings.HasPrefix(hash, argonPrefix) {
		return nil
	}
	newHash, err := HashPassword(password)
	if err != nil {
		return err
	}
	_, err = database.Exec(`UPDATE family_members SET password_hash = ? WHERE id = ? AND password_hash = ?`, newHash, memberID, hash)
	return err
}

// ResetPassword is the way back in when nobody can sign in. It also undoes Disable.
func ResetPassword(database *db.DB, username, password string) error {
	hash, err := HashPassword(password)
	if err != nil {
		return err
	}
	tx, err := database.Begin()
	if err != nil {
		return fmt.Errorf("could not save the new password: %w", err)
	}
	defer tx.Rollback()
	var id string
	err = tx.QueryRow(`UPDATE family_members SET password_hash = ?, disabled = FALSE
		WHERE LOWER(username) = LOWER(?) AND username != '' AND role != 'kiosk' RETURNING id`, hash, username).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return fmt.Errorf("nobody has the username %q", username)
	}
	if err != nil {
		return fmt.Errorf("could not save the new password: %w", err)
	}
	if err := errors.Join(EndUnfinished(tx, id), DeleteOtherMemberSessions(tx, id, "")); err != nil {
		return fmt.Errorf("could not save the new password: %w", err)
	}
	return tx.Commit()
}
