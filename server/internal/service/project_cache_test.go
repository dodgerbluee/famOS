package service

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
)

func TestProjectTasksAreSharedUntilAWrite(t *testing.T) {
	var reads atomic.Int32
	svc, _ := setupVikunjaTest(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			json.NewEncoder(w).Encode(map[string]any{"id": 1, "title": "x"})
			return
		}
		reads.Add(1)
		json.NewEncoder(w).Encode([]map[string]any{{"id": 1, "title": "Dishes"}})
	}))
	var wait sync.WaitGroup
	for range 8 {
		wait.Go(func() {
			tasks, err := svc.GetTasksForProject(context.Background(), 5)
			if err != nil || len(tasks) != 1 {
				t.Errorf("tasks = %+v, %v", tasks, err)
				return
			}
			tasks[0].Title = "changed by one caller"
		})
	}
	wait.Wait()
	if tasks, _ := svc.GetTasksForProject(context.Background(), 5); reads.Load() != 1 || tasks[0].Title != "Dishes" {
		t.Fatalf("%d reads, title %q; want one shared read and private copies", reads.Load(), tasks[0].Title)
	}
	if err := svc.DeleteTask(context.Background(), 1); err != nil {
		t.Fatal(err)
	}
	svc.GetTasksForProject(context.Background(), 5)
	if reads.Load() != 2 {
		t.Fatalf("%d reads; a write must refresh the list", reads.Load())
	}
}
