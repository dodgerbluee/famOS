package service

import "testing"

func TestASavedKeyStaysWithItsServer(t *testing.T) {
	for _, c := range []struct {
		key, before, after string
		ok                 bool
	}{
		{"k", "http://nas:5055", "http://nas:5055/base", true},
		{"k", "http://NAS:5055", "https://nas", true},
		{"k", "https://nas", "http://nas", false},
		{"k", "http://nas:5055", "http://nas:9999", false},
		{"k", "http://nas:5055", "http://other:5055", false},
		{"k", "http://nas:5055", "http://nas:5055@other", false},
		{"k", "", "http://other", false},
		{"k", "http://nas", "", true},
		{"", "http://nas", "http://other", true},
	} {
		if err := CheckKeptKey(c.key, c.before, c.after); (err == nil) != c.ok {
			t.Errorf("%q to %q: %v", c.before, c.after, err)
		}
	}
}
