package service

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestStatusCache(t *testing.T) {
	var cache StatusCache[string]
	var asked atomic.Int32
	answer := make(chan string)
	slow := func(ctx context.Context) (string, error) {
		asked.Add(1)
		return <-answer, nil
	}
	short := func() context.Context {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Millisecond)
		t.Cleanup(cancel)
		return ctx
	}
	for range 3 {
		if _, err := cache.Get(short(), "a", slow); !errors.Is(err, ErrStillLoading) {
			t.Fatalf("a slow service: %v", err)
		}
	}
	answer <- "up"
	if val, err := cache.Get(context.Background(), "a", slow); err != nil || val != "up" || asked.Load() != 1 {
		t.Fatalf("%q, %v after %d questions", val, err, asked.Load())
	}

	down := func(context.Context) (string, error) {
		asked.Add(1)
		return "", errors.New("down")
	}
	for range 3 {
		if _, err := cache.Get(context.Background(), "b", down); err == nil || err.Error() != "down" {
			t.Fatalf("a service that is down: %v", err)
		}
	}
	if asked.Load() != 2 {
		t.Fatalf("asked %d times", asked.Load())
	}

	cache.val, cache.err, cache.at = "older", nil, time.Now().Add(-time.Minute)
	if val, err := cache.Get(short(), "b", down); err != nil || val != "older" {
		t.Fatalf("while asking again: %q, %v", val, err)
	}
}

func TestAForgottenAnswerIsAskedForAgain(t *testing.T) {
	var cache StatusCache[string]
	says := func(answer string) func(context.Context) (string, error) {
		return func(context.Context) (string, error) { return answer, nil }
	}
	cache.Get(context.Background(), "a", says("before"))
	cache.Forget()
	if val, err := cache.Get(context.Background(), "a", says("after")); err != nil || val != "after" {
		t.Fatalf("after a change: %q, %v", val, err)
	}

	// An answer that was on its way during the change is not shown.
	cache.Forget()
	started, answer, got := make(chan struct{}), make(chan struct{}), make(chan error)
	go func() {
		_, err := cache.Get(context.Background(), "a", func(context.Context) (string, error) {
			close(started)
			<-answer
			return "old", nil
		})
		got <- err
	}()
	<-started
	cache.Forget()
	close(answer)
	if err := <-got; !errors.Is(err, ErrStillLoading) {
		t.Fatalf("an old answer: %v", err)
	}
	if val, _ := cache.Get(context.Background(), "a", says("new")); val != "new" {
		t.Fatalf("got %q", val)
	}
}
