package auth

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/sandershome/server/internal/db"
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

// checks bounds how many passwords are worked on at once. Each takes a processor
// and 19 MB for a while, on purpose, and the rest of the house still needs the server.
var checks = make(chan struct{}, max(2, runtime.NumCPU()/2))

// The smallest settings that OWASP advises, so that a Raspberry Pi keeps up.
const (
	argonMemory = 19 * 1024
	argonTime   = 2
	argonPrefix = "$argon2id$v=19$m=19456,t=2,p=1$"
)

func argonKey(password string, salt []byte) []byte {
	checks <- struct{}{}
	defer func() { <-checks }()
	return argon2.IDKey([]byte(password), salt, argonTime, argonMemory, 1, 32)
}

func HashPassword(password string) (string, error) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		return "", err
	}
	b64 := base64.RawStdEncoding.EncodeToString
	return argonPrefix + b64(salt) + "$" + b64(argonKey(password, salt)), nil
}

func CheckPassword(hash, password string) bool {
	encoded, isArgon := strings.CutPrefix(hash, argonPrefix)
	if !isArgon {
		checks <- struct{}{}
		defer func() { <-checks }()
		return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
	}
	salt64, key64, _ := strings.Cut(encoded, "$")
	salt, saltErr := base64.RawStdEncoding.DecodeString(salt64)
	key, keyErr := base64.RawStdEncoding.DecodeString(key64)
	return saltErr == nil && keyErr == nil && len(key) == 32 && subtle.ConstantTimeCompare(key, argonKey(password, salt)) == 1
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
	var id string
	err = database.QueryRow(`UPDATE family_members SET password_hash = ?, disabled = FALSE
		WHERE LOWER(username) = LOWER(?) AND username != '' AND role != 'kiosk' RETURNING id`, hash, username).Scan(&id)
	if err != nil {
		return fmt.Errorf("nobody has the username %q", username)
	}
	return DeleteOtherMemberSessions(database, id, "")
}
