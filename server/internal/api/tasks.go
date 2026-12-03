package api

import (
	"database/sql"
	"net/http"
	"strconv"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/sandershome/server/internal/auth"
	"github.com/sandershome/server/internal/db"
	"github.com/sandershome/server/internal/service"
)

type TasksHandler struct {
	vikunja  *service.VikunjaService
	activity *service.ActivityService
	db       *db.DB
	loc      *time.Location
}

func choreCompletionDeadline(due time.Time, loc *time.Location) time.Time {
	localDue := due.In(loc)
	return time.Date(localDue.Year(), localDue.Month(), localDue.Day()+1, 3, 0, 0, 0, loc)
}

func NewTasksHandler(vikunja *service.VikunjaService, activity *service.ActivityService, database *db.DB, loc *time.Location) *TasksHandler {
	return &TasksHandler{vikunja: vikunja, activity: activity, db: database, loc: loc}
}

func (h *TasksHandler) ListMyTasks(w http.ResponseWriter, r *http.Request) {
	projectID, ok := h.projectForRequest(w, r, r.URL.Query().Get("memberId"))
	if !ok {
		return
	}
	if projectID == 0 {
		writeJSON(w, http.StatusOK, []any{})
		return
	}

	tasks, err := h.vikunja.GetTasksForProject(r.Context(), projectID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to fetch tasks")
		return
	}
	if tasks == nil {
		tasks = []service.VikunjaTask{}
	}
	writeJSON(w, http.StatusOK, tasks)
}

func (h *TasksHandler) projectForRequest(w http.ResponseWriter, r *http.Request, memberID string) (int64, bool) {
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return 0, false
	}
	if memberID == "" {
		memberID = user.MemberID
	}

	var projectID int64
	var role string
	err := h.db.QueryRow(`SELECT COALESCE(vikunja_project_id, 0), role FROM family_members WHERE id = ? AND family_id = ?`, memberID, user.FamilyID).Scan(&projectID, &role)
	if err != nil {
		writeError(w, http.StatusNotFound, "family member not found")
		return 0, false
	}
	if role == "kiosk" {
		writeError(w, http.StatusBadRequest, "kiosks do not have tasks")
		return 0, false
	}
	return projectID, true
}

func (h *TasksHandler) Create(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title     string `json:"title"`
		DueDate   string `json:"dueDate"`
		StartDate string `json:"startDate"`
		Repeat    string `json:"repeat"`
		MemberID  string `json:"memberId"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Title == "" {
		writeError(w, http.StatusBadRequest, "title is required")
		return
	}

	projectID, ok := h.projectForRequest(w, r, req.MemberID)
	if !ok {
		return
	}
	if projectID == 0 {
		writeError(w, http.StatusBadRequest, "no Vikunja project configured for this member")
		return
	}

	params := service.CreateTaskParams{ProjectID: projectID, Title: req.Title, DueDate: req.DueDate}
	switch req.Repeat {
	case "", "none":
	case "daily":
		params.RepeatAfter = 86400
	case "weekly":
		params.RepeatAfter = 7 * 86400
	case "monthly":
		params.RepeatMode = service.VikunjaMonthlyRepeatMode
	default:
		writeError(w, http.StatusBadRequest, "invalid repeat schedule")
		return
	}
	if due, err := dateOnly(req.DueDate, h.loc); err == nil {
		params.DueDate = time.Date(due.Year(), due.Month(), due.Day(), 23, 59, 59, 0, h.loc).Format(time.RFC3339)
	}
	if req.StartDate != "" {
		start, err := dateOnly(req.StartDate, h.loc)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid start date")
			return
		}
		if due, err := time.Parse(time.RFC3339, params.DueDate); err == nil && start.After(due) {
			writeError(w, http.StatusBadRequest, "start date must be on or before the due date")
			return
		}
		params.StartDate = start.Format(time.RFC3339)
	}
	taskID, err := h.vikunja.CreateTask(r.Context(), params)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to create task: "+err.Error())
		return
	}

	writeJSON(w, http.StatusCreated, map[string]int64{"id": taskID})
}

func (h *TasksHandler) Complete(w http.ResponseWriter, r *http.Request) {
	taskIDStr := chi.URLParam(r, "taskId")
	taskID, err := strconv.ParseInt(taskIDStr, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid task ID")
		return
	}

	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	task, err := h.vikunja.GetTask(r.Context(), taskID)
	if err != nil {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	memberID, role, err := h.activity.MemberForProject(user.FamilyID, task.ProjectID)
	if err == sql.ErrNoRows {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to verify task")
		return
	}

	kind := "task"
	dateKey := time.Now().In(h.loc).Format("2006-01-02")
	if task.DueDate != "" {
		if due, parseErr := time.Parse(time.RFC3339, task.DueDate); parseErr == nil {
			localDue := due.In(h.loc)
			dateKey = localDue.Format("2006-01-02")
			if role == "kid" {
				deadline := choreCompletionDeadline(due, h.loc)
				if time.Now().In(h.loc).After(deadline) {
					writeError(w, http.StatusConflict, "This chore is closed. Chores can only be completed up to 3 hours after their due day.")
					return
				}
			}
		}
	}
	if role == "kid" {
		kind = "chore"
	}
	_ = h.activity.Snapshot(r.Context(), user.FamilyID)
	if err := h.vikunja.CompleteTask(r.Context(), taskID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to complete task")
		return
	}
	if !task.Done {
		_ = h.activity.RecordCompletion(user.FamilyID, memberID, kind, dateKey)
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "completed"})
}

func (h *TasksHandler) Uncomplete(w http.ResponseWriter, r *http.Request) {
	taskIDStr := chi.URLParam(r, "taskId")
	taskID, err := strconv.ParseInt(taskIDStr, 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid task ID")
		return
	}

	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return
	}
	task, err := h.vikunja.GetTask(r.Context(), taskID)
	if err != nil {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	memberID, role, err := h.activity.MemberForProject(user.FamilyID, task.ProjectID)
	if err != nil {
		writeError(w, http.StatusNotFound, "task not found")
		return
	}
	if err := h.vikunja.UncompleteTask(r.Context(), taskID); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to uncomplete task")
		return
	}

	if task.Done {
		kind := "task"
		if role == "kid" {
			kind = "chore"
		}
		activityDate := time.Now()
		if due, err := time.Parse(time.RFC3339, task.DueDate); err == nil {
			activityDate = due
		}
		_ = h.activity.RecordUncompletion(user.FamilyID, memberID, kind, activityDate.In(h.loc).Format("2006-01-02"))
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "uncompleted"})
}
