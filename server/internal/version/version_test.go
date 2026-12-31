package version

import "testing"

func TestOnlyAReleaseNumberCounts(t *testing.T) {
	for _, test := range []struct{ number, older, want string }{
		{"1.4.2", "", "1.4.2"},
		{"dev", "v1.3.0", "1.3.0"},
		{"1.4.2", "0123456789abcdef0123456789abcdef01234567", "1.4.2"},
		{"dev", "0123456789abcdef0123456789abcdef01234567", "dev"},
		{"", "", "dev"},
		{"2.0.0-rc.1", "", "2.0.0-rc.1"},
	} {
		if got := pick(test.number, test.older); got != test.want {
			t.Errorf("%q and %q: got %s, want %s", test.number, test.older, got, test.want)
		}
	}
}
