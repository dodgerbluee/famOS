package service

import (
	"testing"
	"time"
)

func TestTTLCacheExpires(t *testing.T) {
	// Generous TTL so the hit can never lapse on a slow CI runner; expiry is
	// simulated by backdating the cache's recorded timestamp instead of sleeping.
	c := NewTTLCache[int](10 * time.Second)
	if _, ok := c.Get(); ok {
		t.Fatal("empty cache should miss")
	}
	c.Set(7)
	if v, ok := c.Get(); !ok || v != 7 {
		t.Fatalf("expected 7, got %v ok=%v", v, ok)
	}
	// Single-goroutine test, so adjusting the timestamp directly is safe.
	c.at = c.at.Add(-11 * time.Second)
	if _, ok := c.Get(); ok {
		t.Fatal("expired cache should miss")
	}
}
