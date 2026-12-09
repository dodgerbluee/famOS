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
	chores   *service.ChoreTemplateService
}

func choreCompletionDeadline(due time.Time, loc *time.Location) time.Time {
	localDue := due.In(loc)
	return time.Date(localDue.Year(), localDue.Month(), localDue.Day()+1, 3, 0, 0, 0, loc)
}

func NewTasksHandler(vikunja *service.VikunjaService, activity *service.ActivityService, database *db.DB, loc *time.Location, chores *service.ChoreTemplateService) *TasksHandler {
	return &TasksHandler{vikunja: vikunja, activity: activity, db: database, loc: loc, chores: chores}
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
	memberID := r.URL.Query().Get("memberId")
	if memberID == "" {
		memberID = auth.UserFromContext(r.Context()).MemberID
	}
	completions, err := service.ListRecurringCompletions(h.db, memberID, projectID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to fetch task completion status")
		return
	}
	today := time.Now().In(h.loc).Format(time.DateOnly)
	for i := range tasks {
		if completion, ok := completions[tasks[i].ID]; ok && completion.StillCurrent(tasks[i], today) {
			tasks[i].Done = true
			tasks[i].DueDate = completion.Original.Due
			tasks[i].StartDate = completion.Original.Start
		}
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
	unlock := h.chores.LockTaskChanges()
	defer unlock()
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

	now := time.Now().In(h.loc)
	kind := "task"
	dateKey := now.Format(time.DateOnly)
	choreTask := *task
	if task.Recurring {
		completions, err := service.ListRecurringCompletions(h.db, memberID, task.ProjectID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check task completion")
			return
		}
		if completion, ok := completions[task.ID]; ok {
			if completion.StillCurrent(*task, dateKey) {
				writeJSON(w, http.StatusOK, map[string]string{"status": "completed"})
				return
			}
			choreTask = completion.ChoreSchedule(*task, h.loc)
		}
	}
	if task.Done {
		writeJSON(w, http.StatusOK, map[string]string{"status": "completed"})
		return
	}
	if task.DueDate != "" {
		if due, parseErr := time.Parse(time.RFC3339, task.DueDate); parseErr == nil {
			localDue := due.In(h.loc)
			dateKey = localDue.Format("2006-01-02")
			if role == "kid" && !task.Recurring {
				if dateKey > now.Format(time.DateOnly) {
					writeError(w, http.StatusConflict, "This chore is scheduled for a future day.")
					return
				}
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
		if task.Recurring {
			dateKey = service.ChoreDayKey(choreTask, now)
			if dateKey == "" {
				writeError(w, http.StatusConflict, "This chore is outside its completion window.")
				return
			}
		}
	}
	_ = h.activity.Snapshot(r.Context(), user.FamilyID)
	if role == "kid" {
		normalized := service.NormalizeChoreRepeat(*task)
		if normalized.RepeatAfter != task.RepeatAfter {
			// Vikunja advances dates using the interval already stored on the
			// task, so repair that interval before marking the task done.
			if _, err := h.vikunja.SetTaskDone(r.Context(), normalized, false, normalized.Schedule()); err != nil {
				writeError(w, http.StatusBadGateway, "failed to repair chore repeat schedule")
				return
			}
			task = &normalized
		}
	}
	updated, err := h.vikunja.SetTaskDone(r.Context(), *task, true, task.Schedule())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to complete task")
		return
	}
	if task.Recurring {
		if err := service.SaveRecurringCompletion(h.db, memberID, *task, updated, dateKey, now, role == "kid"); err != nil {
			_, _ = h.vikunja.SetTaskDone(r.Context(), *task, false, task.Schedule())
			writeError(w, http.StatusInternalServerError, "failed to save recurring task completion")
			return
		}
	}
	if role == "kid" && !task.Recurring {
		_, err := h.db.ExecContext(r.Context(), `INSERT INTO chore_occurrence_completions (member_id, task_id, date_key, completed_at)
			VALUES (?, ?, ?, ?) ON CONFLICT(member_id, task_id, date_key) DO UPDATE SET completed_at = excluded.completed_at`,
			memberID, task.ID, dateKey, now.Format(time.RFC3339Nano))
		if err != nil {
			_, _ = h.vikunja.SetTaskDone(r.Context(), *task, false, task.Schedule())
			writeError(w, http.StatusInternalServerError, "failed to save chore completion")
			return
		}
	}

	_ = h.activity.RecordCompletion(user.FamilyID, memberID, kind, dateKey)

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
	unlock := h.chores.LockTaskChanges()
	defer unlock()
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
	now := time.Now().In(h.loc)
	schedule := task.Schedule()
	dateKey := now.Format(time.DateOnly)
	if due, err := time.Parse(time.RFC3339, schedule.Due); err == nil {
		dateKey = due.In(h.loc).Format(time.DateOnly)
	}
	wasDone := task.Done
	undoOccurrence := false
	if task.Recurring {
		completions, err := service.ListRecurringCompletions(h.db, memberID, task.ProjectID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to check task completion")
			return
		}
		if completion, ok := completions[task.ID]; ok && completion.StillCurrent(*task, now.Format(time.DateOnly)) {
			schedule = completion.Original
			dateKey = completion.DateKey
			wasDone = true
			undoOccurrence = true
		}
	}
	if role == "kid" && wasDone {
		day, err := time.ParseInLocation(time.DateOnly, dateKey, h.loc)
		if err == nil && (dateKey > now.Format(time.DateOnly) || now.After(choreCompletionDeadline(day, h.loc))) {
			writeError(w, http.StatusConflict, "This chore is outside its completion window.")
			return
		}
	}
	if wasDone {
		if role == "kid" {
			normalized := service.NormalizeChoreRepeat(*task)
			task = &normalized
		}
		if _, err := h.vikunja.SetTaskDone(r.Context(), *task, false, schedule); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to uncomplete task")
			return
		}
		var historyErr error
		if undoOccurrence {
			historyErr = service.RemoveRecurringCompletion(h.db, memberID, task.ID)
		} else if role == "kid" && !task.Recurring {
			historyDate := dateKey
			if task.DueDate == "" {
				if doneAt, err := time.Parse(time.RFC3339, task.DoneAt); err == nil {
					historyDate = doneAt.In(h.loc).Format(time.DateOnly)
				}
			}
			_, historyErr = h.db.ExecContext(r.Context(), `DELETE FROM chore_occurrence_completions
				WHERE member_id = ? AND task_id = ? AND date_key = ?`, memberID, task.ID, historyDate)
		}
		if historyErr != nil {
			writeError(w, http.StatusInternalServerError, "failed to update chore history")
			return
		}

		kind := "task"
		if role == "kid" {
			kind = "chore"
		}
		_ = h.activity.RecordUncompletion(user.FamilyID, memberID, kind, dateKey)
	}

	writeJSON(w, http.StatusOK, map[string]string{"status": "uncompleted"})
}
