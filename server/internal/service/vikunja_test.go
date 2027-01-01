package service

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

func setupVikunjaTest(t *testing.T, handler http.Handler) (*VikunjaService, *httptest.Server) {
	t.Helper()
	ts := httptest.NewServer(handler)

	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	database.Exec(`INSERT INTO app_settings (key, value) VALUES ('vikunja_url', ?)`, `"`+ts.URL+`"`)
	database.Exec(`INSERT INTO app_settings (key, value) VALUES ('vikunja_api_key', ?)`, `"test-api-key"`)

	svc := NewVikunjaService(database, time.UTC)
	t.Cleanup(func() {
		ts.Close()
		database.Close()
	})
	return svc, ts
}

func TestCreateProject(t *testing.T) {
	var receivedBody map[string]interface{}
	var receivedAuth string

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || r.URL.Path != "/api/v1/projects" {
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		receivedAuth = r.Header.Get("Authorization")
		json.NewDecoder(r.Body).Decode(&receivedBody)
		json.NewEncoder(w).Encode(map[string]interface{}{"id": 42, "title": receivedBody["title"]})
	})

	svc, _ := setupVikunjaTest(t, handler)

	projectID, err := svc.CreateProject(context.Background(), "Alex", 10)
	if err != nil {
		t.Fatalf("CreateProject returned error: %v", err)
	}
	if projectID != 42 {
		t.Errorf("expected project ID 42, got %d", projectID)
	}
	if receivedAuth != "Bearer test-api-key" {
		t.Errorf("expected Bearer auth header, got %q", receivedAuth)
	}
	if receivedBody["title"] != "Alex" {
		t.Errorf("expected title 'Alex', got %v", receivedBody["title"])
	}
	if receivedBody["parent_project_id"] != float64(10) {
		t.Errorf("expected parent_project_id 10, got %v", receivedBody["parent_project_id"])
	}
}

func TestDeleteProject(t *testing.T) {
	var receivedMethod, receivedPath, receivedAuth string

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedMethod = r.Method
		receivedPath = r.URL.Path
		receivedAuth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"message": "success"})
	})

	svc, _ := setupVikunjaTest(t, handler)

	err := svc.DeleteProject(context.Background(), 42)
	if err != nil {
		t.Fatalf("DeleteProject returned error: %v", err)
	}
	if receivedMethod != http.MethodDelete {
		t.Errorf("expected DELETE, got %s", receivedMethod)
	}
	if receivedPath != "/api/v1/projects/42" {
		t.Errorf("expected path /api/v1/projects/42, got %s", receivedPath)
	}
	if receivedAuth != "Bearer test-api-key" {
		t.Errorf("expected Bearer auth header, got %q", receivedAuth)
	}
}

func TestCreateTask(t *testing.T) {
	var receivedBody map[string]any
	var receivedPath string

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedPath = r.URL.Path
		json.NewDecoder(r.Body).Decode(&receivedBody)
		json.NewEncoder(w).Encode(map[string]any{"id": 99})
	})

	svc, _ := setupVikunjaTest(t, handler)

	taskID, err := svc.CreateTask(context.Background(), CreateTaskParams{
		ProjectID:   42,
		Title:       "Make your bed",
		StartDate:   "2026-12-01T00:00:00-06:00",
		RepeatAfter: 86400,
		Labels:      []string{"template:abc123"},
	})
	if err != nil {
		t.Fatalf("CreateTask returned error: %v", err)
	}
	if taskID != 99 {
		t.Errorf("expected task ID 99, got %d", taskID)
	}
	if receivedPath != "/api/v1/projects/42/tasks" {
		t.Errorf("expected path /api/v1/projects/42/tasks, got %s", receivedPath)
	}
	if receivedBody["title"] != "Make your bed" {
		t.Errorf("expected title 'Make your bed', got %v", receivedBody["title"])
	}
	if receivedBody["start_date"] != "2026-12-01T00:00:00-06:00" {
		t.Errorf("unexpected start date: %v", receivedBody["start_date"])
	}
	if receivedBody["repeat_after"] != float64(86400) {
		t.Errorf("expected repeat_after 86400, got %v", receivedBody["repeat_after"])
	}
	labels, ok := receivedBody["labels"].([]any)
	if !ok || len(labels) != 1 {
		t.Fatalf("expected 1 label, got %v", receivedBody["labels"])
	}
	labelMap, ok := labels[0].(map[string]any)
	if !ok || labelMap["title"] != "template:abc123" {
		t.Errorf("expected label title 'template:abc123', got %v", labels[0])
	}
}

func TestDeleteTask(t *testing.T) {
	var receivedMethod, receivedPath string

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedMethod = r.Method
		receivedPath = r.URL.Path
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"message": "success"})
	})

	svc, _ := setupVikunjaTest(t, handler)

	err := svc.DeleteTask(context.Background(), 99)
	if err != nil {
		t.Fatalf("DeleteTask returned error: %v", err)
	}
	if receivedMethod != http.MethodDelete {
		t.Errorf("expected DELETE, got %s", receivedMethod)
	}
	if receivedPath != "/api/v1/tasks/99" {
		t.Errorf("expected path /api/v1/tasks/99, got %s", receivedPath)
	}
}

func TestGetCompletedTasks(t *testing.T) {
	var receivedPath, receivedQuery string

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedPath = r.URL.Path
		receivedQuery = r.URL.RawQuery
		tasks := []map[string]any{
			{
				"id": 10, "title": "Make your bed", "done": true,
				"done_at": "2026-08-08T10:00:00Z", "project_id": 42,
				"labels": []map[string]any{{"title": "template:abc123"}},
			},
			{
				"id": 11, "title": "Undone task", "done": false,
				"project_id": 42, "labels": []map[string]any{},
			},
		}
		json.NewEncoder(w).Encode(tasks)
	})

	svc, _ := setupVikunjaTest(t, handler)

	tasks, err := svc.GetCompletedTasks(context.Background(), 42)
	if err != nil {
		t.Fatalf("GetCompletedTasks returned error: %v", err)
	}
	if receivedPath != "/api/v1/projects/42/tasks" {
		t.Errorf("expected path /api/v1/projects/42/tasks, got %s", receivedPath)
	}
	if receivedQuery == "" {
		t.Error("expected query params for filtering done tasks")
	}
	if len(tasks) != 1 {
		t.Fatalf("expected 1 completed task, got %d", len(tasks))
	}
	if tasks[0].ID != 10 {
		t.Errorf("expected task ID 10, got %d", tasks[0].ID)
	}
	if tasks[0].Title != "Make your bed" {
		t.Errorf("expected title 'Make your bed', got %s", tasks[0].Title)
	}
	if len(tasks[0].Labels) != 1 || tasks[0].Labels[0] != "template:abc123" {
		t.Errorf("expected label 'template:abc123', got %v", tasks[0].Labels)
	}
}

func TestProjectTasksExposeRecurrence(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/projects/42/tasks" {
			t.Errorf("unexpected project path: %s", r.URL.Path)
		}
		w.Header().Set("X-Pagination-Total-Pages", "2")
		switch r.URL.Query().Get("page") {
		case "1":
			w.Write([]byte(`[
				{"id":1,"title":"One-time task"},
				{"id":2,"title":"Daily task","repeat_after":86400,"start_date":"2026-12-01T06:00:00Z"}
			]`))
		case "2":
			w.Write([]byte(`[
				{"id":3,"title":"Monthly task","repeat_mode":1,"start_date":"0001-01-01T00:00:00Z"},
				{"id":4,"title":"Repeat from completion","repeat_after":604800,"repeat_mode":2}
			]`))
		default:
			t.Errorf("unexpected page: %s", r.URL)
			http.NotFound(w, r)
		}
	})
	svc, _ := setupVikunjaTest(t, handler)
	tasks, err := svc.GetTasksForProject(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	if len(tasks) != 4 || tasks[0].Recurring || !tasks[1].Recurring || !tasks[2].Recurring || !tasks[3].Recurring {
		t.Fatalf("unexpected task recurrence: %+v", tasks)
	}
	if tasks[1].StartDate != "2026-12-01T06:00:00Z" || tasks[2].StartDate != "" {
		t.Fatalf("unexpected task start dates: %+v", tasks)
	}
}

func TestUpdateChoreTaskSendsRepeatRuleAndReopensTask(t *testing.T) {
	const due = "2026-12-10T23:59:59-06:00"
	svc, _ := setupVikunjaTest(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		err := json.NewDecoder(r.Body).Decode(&body)
		if err != nil || r.Method != http.MethodPost || r.URL.Path != "/api/v1/tasks/55" {
			t.Errorf("unexpected request %s %s: %v", r.Method, r.URL.Path, err)
		}
		if body["repeat_after"] != float64(86400) || body["repeat_mode"] != float64(0) ||
			body["done"] != false || body["due_date"] != due {
			t.Errorf("wrong Vikunja repair payload: %+v", body)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": 55, "title": "Clean your room", "repeat_after": 86400, "repeat_mode": 0, "done": false, "due_date": due,
		})
	}))
	task, err := svc.UpdateChoreTask(context.Background(), 55, ChoreTaskUpdate{
		Title: "Clean your room", RepeatAfter: 86400, Reopen: true, DueDate: due,
	})
	if err != nil || task.Done || !task.Recurring {
		t.Fatalf("expected a reopened repeating task, got %+v, %v", task, err)
	}
}

// pagedTasks serves 120 finished tasks, one a day, 50 to a page like a real server.
func pagedTasks(pages *[]string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !strings.HasSuffix(r.URL.Path, "/tasks") {
			w.Write([]byte("[]"))
			return
		}
		*pages = append(*pages, r.URL.Query().Get("page"))
		page, _ := strconv.Atoi(r.URL.Query().Get("page"))
		tasks := []map[string]any{}
		for i := (page - 1) * 50; i < min(page*50, 120); i++ {
			tasks = append(tasks, map[string]any{"id": i + 1, "title": "Task", "project_id": 42,
				"done": strings.Contains(r.URL.RawQuery, "filter_done"), "done_at": time.Now().AddDate(0, 0, -3*i).Format(time.RFC3339)})
		}
		w.Header().Set("X-Pagination-Total-Pages", "3")
		json.NewEncoder(w).Encode(tasks)
	})
}

func TestTaskListsReadEveryPage(t *testing.T) {
	var pages []string
	svc, _ := setupVikunjaTest(t, pagedTasks(&pages))
	tasks, err := svc.GetTasksForProject(context.Background(), 42)
	if err != nil || len(tasks) != 120 {
		t.Fatalf("project: %d tasks, err %v; want 120", len(tasks), err)
	}
	status, err := svc.GetTasks(context.Background())
	if err != nil || status.Total != 120 {
		t.Fatalf("summary: %+v, err %v; want 120 open", status, err)
	}
}

func TestCompletedTasksStopAtTheOldestDayShown(t *testing.T) {
	var pages []string
	svc, _ := setupVikunjaTest(t, pagedTasks(&pages))
	tasks, err := svc.GetCompletedTasks(context.Background(), 42)
	if err != nil {
		t.Fatal(err)
	}
	// Page one already reaches back 147 days, past the 100 that are kept.
	if len(tasks) != 50 || len(pages) != 1 {
		t.Fatalf("%d tasks from pages %v; want 50 from one page", len(tasks), pages)
	}
}
