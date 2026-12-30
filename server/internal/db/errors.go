package db

import "strings"

// IsDuplicate says whether a unique value was taken by another row.
func IsDuplicate(err error) bool {
	return err != nil && strings.Contains(err.Error(), "UNIQUE constraint failed")
}
