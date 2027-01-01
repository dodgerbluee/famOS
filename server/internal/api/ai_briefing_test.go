package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/config"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

// The briefing provider call must run detached from the request context:
// a client navigating away mid-generation previously canceled the call,
// cached nothing, and turned every reload into another doomed 500.
func TestBriefingSurvivesClientCancelAndSharesGeneration(t *testing.T) {
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { database.Close() })
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	var completions atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			json.NewEncoder(w).Encode(map[string]any{"data": []any{}})
		case "/v1/chat/completions":
			completions.Add(1)
			var request struct {
				Messages []struct {
					Role    string `json:"role"`
					Content string `json:"content"`
				} `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
				t.Errorf("decode briefing request: %v", err)
			}
			var prompt string
			for _, message := range request.Messages {
				if message.Role == "user" {
					prompt = message.Content
					break
				}
			}
			for _, instruction := range []string{"Current local time:", "under 35 words", "Happy anniversary, Aída and Javier!", "overnight or tomorrow morning", "Skip completed activities"} {
				if !strings.Contains(prompt, instruction) {
					t.Errorf("briefing prompt is missing %q", instruction)
				}
			}
			time.Sleep(50 * time.Millisecond) // let concurrent requests pile up
			content := `{"date":"2026-10-19","summary":"A calm day ahead.","highlights":["School","Dinner at 6"]}`
			json.NewEncoder(w).Encode(map[string]any{
				"choices": []map[string]any{
					{"message": map[string]string{"role": "assistant", "content": content}, "finish_reason": "stop"},
				},
			})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	database.Exec(`INSERT INTO ai_providers (id, name, url, model, kind, active) VALUES (?, 'fake', ?, 'm', 'openai', 1)`, uuid.NewString(), srv.URL)

	cfg := &config.Config{SessionSecret: "test-secret"}
	svc := NewServices(database, cfg)
	h := NewAIHandler(svc.AI, svc.Weather, svc.Calendar, svc.Cash, time.UTC)

	// Request whose context is already canceled — the old code died here.
	reqCtx, cancel := context.WithCancel(auth.WithUser(context.Background(), &auth.UserInfo{Role: "parent"}))
	cancel()
	req := httptest.NewRequest(http.MethodGet, "/api/ai/briefing", nil).WithContext(reqCtx)
	rec := httptest.NewRecorder()
	h.GetDailyBriefing(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("canceled-context briefing: got %d %s, want 200", rec.Code, rec.Body.String())
	}
	var body struct {
		Summary string `json:"summary"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Summary != "A calm day ahead." {
		t.Fatalf("unexpected body: %s", rec.Body.String())
	}
	if got := completions.Load(); got != 1 {
		t.Fatalf("provider calls = %d, want 1", got)
	}

	// Someone who may not see balances or the calendar does not get the summary of them.
	kid := auth.WithUser(context.Background(), &auth.UserInfo{Role: "kid", Overrides: map[string]bool{"sanders_cash.view": false}})
	rec = httptest.NewRecorder()
	h.GetDailyBriefing(rec, httptest.NewRequest(http.MethodGet, "/api/ai/briefing", nil).WithContext(kid))
	if rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), "calm") {
		t.Fatalf("briefing without permission: %d %s", rec.Code, rec.Body)
	}

	// Follow-up loads are served from cache — no additional provider calls.
	var wg sync.WaitGroup
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			rec := httptest.NewRecorder()
			h.GetDailyBriefing(rec, httptest.NewRequest(http.MethodGet, "/api/ai/briefing", nil).WithContext(reqCtx))
			if !strings.Contains(rec.Body.String(), "A calm day ahead.") {
				t.Errorf("cached briefing: %s", rec.Body)
			}
			if rec.Code != http.StatusOK {
				t.Errorf("cached briefing: got %d, want 200", rec.Code)
			}
		}()
	}
	wg.Wait()

	if got := completions.Load(); got != 1 {
		t.Errorf("provider calls after concurrent cached loads = %d, want 1", got)
	}
}
