package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
)

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(v)
}

// maxJSONBody leaves room for note drawings, the largest JSON the app accepts.
const maxJSONBody = 8 << 20

func readJSON(r *http.Request, v any) error { return readJSONUpTo(maxJSONBody, r, v) }

// readSmallJSON is for what anyone may send before signing in.
func readSmallJSON(r *http.Request, v any) error { return readJSONUpTo(16<<10, r, v) }

func readJSONUpTo(limit int64, r *http.Request, v any) error {
	defer r.Body.Close()
	body, err := io.ReadAll(io.LimitReader(r.Body, limit))
	// No keyboard types a NUL, and it cuts text short in some of the places it ends up.
	if err != nil || bytes.Contains(body, []byte(`\u0000`)) || json.NewDecoder(bytes.NewReader(body)).Decode(v) != nil {
		return errors.New("invalid request body")
	}
	return nil
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// readChecked reads a request into v and answers it itself when it is unusable.
func readChecked(w http.ResponseWriter, r *http.Request, v any, check func() error) bool {
	if readJSON(r, v) != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return false
	}
	if err := check(); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return false
	}
	return true
}
