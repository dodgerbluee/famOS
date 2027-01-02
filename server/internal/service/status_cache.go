package service

import (
	"context"
	"errors"
	"sync"
	"time"
)

const (
	statusFresh   = 20 * time.Second
	statusUsable  = 10 * time.Minute
	statusTimeout = 10 * time.Second
)

// ErrStillLoading means a service has not answered within the caller's time.
var ErrStillLoading = errors.New("still waiting for an answer")

// StatusCache holds the last answer of one service in the home. One question
// is asked at a time, an older answer is shown while a new one is on its way,
// and a failure is remembered too, so a service that is down slows nobody.
type StatusCache[T any] struct {
	mu      sync.Mutex
	address string
	val     T
	err     error
	at      time.Time
	pending chan struct{}
}

// Get answers for the service at address. Another address starts afresh.
func (c *StatusCache[T]) Get(ctx context.Context, address string, fetch func(context.Context) (T, error)) (T, error) {
	c.mu.Lock()
	if c.address != address {
		var none T
		c.address, c.val, c.err, c.at, c.pending = address, none, nil, time.Time{}, nil
	}
	age := time.Since(c.at)
	if !c.at.IsZero() && age < statusFresh {
		defer c.mu.Unlock()
		return c.val, c.err
	}
	pending := c.pending
	if pending == nil {
		pending = make(chan struct{})
		c.pending = pending
		go c.ask(context.WithoutCancel(ctx), pending, fetch)
	}
	if !c.at.IsZero() && c.err == nil && age < statusUsable {
		defer c.mu.Unlock()
		return c.val, nil
	}
	c.mu.Unlock()

	select {
	case <-pending:
		c.mu.Lock()
		defer c.mu.Unlock()
		if c.address != address || c.at.IsZero() {
			var none T
			return none, ErrStillLoading
		}
		return c.val, c.err
	case <-ctx.Done():
		var none T
		return none, ErrStillLoading
	}
}

// Forget makes the next question ask again, after something was changed there.
// An answer already on its way may predate the change, so it is dropped.
func (c *StatusCache[T]) Forget() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at, c.pending = time.Time{}, nil
}

func (c *StatusCache[T]) ask(ctx context.Context, pending chan struct{}, fetch func(context.Context) (T, error)) {
	ctx, cancel := context.WithTimeout(ctx, statusTimeout)
	defer cancel()
	val, err := fetch(ctx)
	c.mu.Lock()
	if c.pending == pending {
		c.val, c.err, c.at, c.pending = val, err, time.Now(), nil
	}
	c.mu.Unlock()
	close(pending)
}
