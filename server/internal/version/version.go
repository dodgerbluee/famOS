// Package version knows which release this is. The build sets both values.
package version

import (
	"regexp"
	"strings"
)

var (
	number = "dev" // -ldflags "-X …/version.number=1.4.2"
	// older is what builds were given before: a tag such as v1.4.2, or a commit.
	older = ""
)

var release = regexp.MustCompile(`^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`)

// Number is the release number, or "dev" for a build that has none. It is never a
// commit, which says nothing to the people at home.
func Number() string { return pick(number, older) }

func pick(candidates ...string) string {
	for _, candidate := range candidates {
		if candidate = strings.TrimPrefix(strings.TrimSpace(candidate), "v"); release.MatchString(candidate) {
			return candidate
		}
	}
	return "dev"
}
