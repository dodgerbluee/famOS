package auth

import "errors"

// CheckNewPassword applies when a password is chosen, never when signing in.
// Kids get a shorter minimum so they can type their own.
func CheckNewPassword(password, role string) error {
	switch {
	case len(password) > 72:
		return errors.New("a password can be at most 72 characters")
	case role == "kid" && len(password) < 4:
		return errors.New("use at least 4 characters for the password")
	case role != "kid" && len(password) < 8:
		return errors.New("use at least 8 characters for the password")
	}
	return nil
}
