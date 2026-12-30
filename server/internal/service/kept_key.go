package service

import (
	"errors"
	"net/url"
	"strings"
)

// ErrKeyNeeded keeps a saved key from being sent to a server it was not meant for.
var ErrKeyNeeded = errors.New("this is another server, so enter its key or password again")

// CheckKeptKey refuses a new address when the key saved for the old one would
// go along with it.
func CheckKeptKey(savedKey, oldAddress, newAddress string) error {
	if savedKey == "" || strings.TrimSpace(newAddress) == "" || sameServer(oldAddress, newAddress) {
		return nil
	}
	return ErrKeyNeeded
}

func sameServer(before, after string) bool {
	a, errA := url.Parse(strings.TrimSpace(before))
	b, errB := url.Parse(strings.TrimSpace(after))
	if errA != nil || errB != nil || a.Hostname() == "" || !strings.EqualFold(a.Hostname(), b.Hostname()) {
		return false
	}
	// Moving to https is safe; the port changes with it.
	return a.Scheme == b.Scheme && a.Port() == b.Port() || a.Scheme == "http" && b.Scheme == "https"
}
