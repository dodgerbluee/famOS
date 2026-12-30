package service

import (
	"context"
	"sync"
	"time"
)

// projectCache remembers each Vikunja project's tasks for a few seconds. Home,
// Chores, Tasks, activity and several screens all read the same lists at once,
// and each used to make its own request. Any write empties it.
type projectCache struct {
	mu      sync.Mutex
	entries map[int64]*projectCacheEntry
	ttl     time.Duration
}

type projectCacheEntry struct {
	ready chan struct{}
	at    time.Time
	tasks []VikunjaTask
	err   error
}

func newProjectCache(ttl time.Duration) *projectCache {
	return &projectCache{entries: map[int64]*projectCacheEntry{}, ttl: ttl}
}

func (c *projectCache) clear() {
	c.mu.Lock()
	c.entries = map[int64]*projectCacheEntry{}
	c.mu.Unlock()
}

// get returns a private copy, because callers adjust tasks for display. Callers
// that arrive during a fetch wait for it instead of starting another.
func (c *projectCache) get(ctx context.Context, projectID int64, fetch func(context.Context) ([]VikunjaTask, error)) ([]VikunjaTask, error) {
	c.mu.Lock()
	entry := c.entries[projectID]
	if entry != nil && !entry.at.IsZero() && time.Since(entry.at) >= c.ttl {
		entry = nil
	}
	if entry == nil {
		entry = &projectCacheEntry{ready: make(chan struct{})}
		c.entries[projectID] = entry
		c.mu.Unlock()

		// One caller leaving the page must not fail the others.
		fetchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		go func() {
			defer cancel()
			tasks, err := fetch(fetchCtx)
			c.mu.Lock()
			entry.tasks, entry.err, entry.at = tasks, err, time.Now()
			if err != nil && c.entries[projectID] == entry {
				delete(c.entries, projectID)
			}
			c.mu.Unlock()
			close(entry.ready)
		}()
	} else {
		c.mu.Unlock()
	}

	select {
	case <-entry.ready:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if entry.err != nil {
		return nil, entry.err
	}
	return append([]VikunjaTask{}, entry.tasks...), nil
}
