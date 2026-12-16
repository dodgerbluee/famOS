package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/google/uuid"
)

const (
	// musicAssistantTimeout bounds one command round trip. Player commands can
	// stall while a device wakes up, so this is longer than the status polls.
	musicAssistantTimeout = 30 * time.Second

	// musicAssistantMaxResponse caps how much of one response is decoded.
	// Library listings are genuinely large, but the server must not allocate
	// without a ceiling on behalf of an upstream it does not control.
	musicAssistantMaxResponse = 32 << 20

	// musicAssistantMaxErrorBody caps what is drained from a rejected command.
	musicAssistantMaxErrorBody = 4 << 10
)

// MusicAssistantClient talks to one Music Assistant server through its HTTP
// API. Every command is a POST to /api carrying the command name, a message id
// and its arguments; on success the response body is the command's return
// value as raw JSON (an array, an object, a scalar or null), not an envelope.
type MusicAssistantClient struct {
	origin string
	token  string
	client *http.Client
}

// musicAssistantRequest is the JSON body Music Assistant expects at POST /api.
type musicAssistantRequest struct {
	Command   string         `json:"command"`
	MessageID string         `json:"message_id"`
	Args      map[string]any `json:"args"`
}

// NewMusicAssistantClient builds a client for one Music Assistant server.
// origin must be a bare http(s) origin (scheme, host and optional port); the
// token is sent as a bearer header on every command.
func NewMusicAssistantClient(origin, token string) (*MusicAssistantClient, error) {
	normalized, err := normalizeMusicAssistantOrigin(origin)
	if err != nil {
		return nil, err
	}

	trimmedToken := strings.TrimSpace(token)
	if trimmedToken == "" {
		return nil, errors.New("music assistant token is required")
	}

	return &MusicAssistantClient{
		origin: normalized,
		token:  trimmedToken,
		client: &http.Client{
			Timeout: musicAssistantTimeout,
			// Following a redirect would hand the bearer token to whatever host
			// the upstream points at, so the configured origin has to answer.
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}, nil
}

// Origin returns the normalized origin the client posts to.
func (c *MusicAssistantClient) Origin() string {
	if c == nil {
		return ""
	}
	return c.origin
}

type MusicAssistantHTTPError struct {
	Command string
	Status  int
}

func (e *MusicAssistantHTTPError) Error() string {
	return fmt.Sprintf("music assistant rejected %s: HTTP %d", e.Command, e.Status)
}

// Call runs one command. When out is non-nil the response body is decoded into
// it, so out must match the value the command returns: a slice for a list, a
// struct or map for an object, a pointer for a nullable result. A null body
// follows the usual JSON rules (it clears pointers, slices and maps and leaves
// other kinds alone) and an empty body leaves out untouched. A nil out discards
// the result, which is what commands with no useful return value should use.
func (c *MusicAssistantClient) Call(ctx context.Context, command string, args map[string]any, out any) error {
	if c == nil {
		return errors.New("music assistant client is not configured")
	}
	if ctx == nil {
		ctx = context.Background()
	}

	name := strings.TrimSpace(command)
	if name == "" {
		return errors.New("music assistant command is required")
	}
	if args == nil {
		// Always send an object so the upstream sees one request shape.
		args = map[string]any{}
	}

	payload, err := json.Marshal(musicAssistantRequest{
		Command:   name,
		MessageID: uuid.NewString(),
		Args:      args,
	})
	if err != nil {
		return fmt.Errorf("encode music assistant command: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.origin+"/api", bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("music assistant request: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := c.client.Do(req)
	if err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return fmt.Errorf("music assistant command %s: %w", name, ctxErr)
		}
		return fmt.Errorf("music assistant unreachable: %w", err)
	}
	defer resp.Body.Close()

	// Anything outside 2xx means the command was rejected. The upstream body
	// can carry internals (paths, token fragments, stack traces), so it is
	// drained and never surfaced.
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		io.Copy(io.Discard, io.LimitReader(resp.Body, musicAssistantMaxErrorBody))
		return &MusicAssistantHTTPError{Command: name, Status: resp.StatusCode}
	}

	if out == nil {
		io.Copy(io.Discard, io.LimitReader(resp.Body, musicAssistantMaxResponse))
		return nil
	}

	dec := json.NewDecoder(io.LimitReader(resp.Body, musicAssistantMaxResponse))
	if err := dec.Decode(out); err != nil && !errors.Is(err, io.EOF) {
		return fmt.Errorf("decode music assistant response: %w", err)
	}
	return nil
}

// normalizeMusicAssistantOrigin validates and canonicalises a configured
// Music Assistant origin: an http or https scheme, a host, and nothing else.
func normalizeMusicAssistantOrigin(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", errors.New("music assistant URL is required")
	}
	if strings.ContainsAny(trimmed, " \t\r\n") {
		return "", errors.New("music assistant URL must be a single http(s) origin")
	}

	parsed, err := url.Parse(trimmed)
	if err != nil {
		return "", errors.New("music assistant URL is not a valid http(s) origin")
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("music assistant URL must use http or https, got %q", parsed.Scheme)
	}
	if parsed.Host == "" {
		return "", errors.New("music assistant URL must include a host")
	}
	if parsed.User != nil {
		return "", errors.New("music assistant URL must not embed credentials")
	}
	if parsed.ForceQuery || parsed.RawQuery != "" {
		return "", errors.New("music assistant URL must not include a query")
	}
	if parsed.Fragment != "" {
		return "", errors.New("music assistant URL must not include a fragment")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", errors.New("music assistant URL must be an origin without a path")
	}

	return parsed.Scheme + "://" + parsed.Host, nil
}
