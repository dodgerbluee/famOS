package api

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/auth"
	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/dodgerbluee/famOS/server/internal/logs"
	"github.com/dodgerbluee/famOS/server/internal/service"
	"github.com/go-chi/chi/v5"
)

type TasksHandler struct {
	vikunja  *service.VikunjaService
	activity *service.ActivityService
	db       *db.DB
	loc      *time.Location
	checkOff *service.CheckOffService
	cash     *service.CashService
	hub      *Hub
}

func NewTasksHandler(vikunja *service.VikunjaService, activity *service.ActivityService, database *db.DB, loc *time.Location, chores *service.ChoreTemplateService, cash *service.CashService, hub *Hub) *TasksHandler {
	return &TasksHandler{vikunja: vikunja, activity: activity, db: database, loc: loc, cash: cash, hub: hub,
		checkOff: service.NewCheckOffService(database, vikunja, chores, activity, cash, loc)}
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
	tasks = slices.Clone(tasks) // The list is shared.
	for i := range tasks {
		if doneAt, err := time.Parse(time.RFC3339, tasks[i].DoneAt); tasks[i].Done && err == nil && doneAt.Year() > 1 {
			tasks[i].DoneOn = doneAt.In(h.loc).Format(time.DateOnly)
		}
		if completion, ok := completions[tasks[i].ID]; ok && completion.StillCurrent(tasks[i], today) {
			tasks[i].Done = true
			tasks[i].DueDate = completion.Original.Due
			tasks[i].StartDate = completion.Original.Start
			tasks[i].DoneOn = completion.DateKey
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
	if err := cleanTitle(&req.Title, "a title"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	projectID, ok := h.projectForRequest(w, r, req.MemberID)
	if !ok {
		return
	}
	if projectID == 0 {
		writeError(w, http.StatusBadRequest, "this person's task list is not ready yet; try again in a moment")
		return
	}

	params := service.CreateTaskParams{ProjectID: projectID, Title: req.Title, DueDate: req.DueDate}
	repeat, err := service.ParseTaskRepeat(req.Repeat)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	params.RepeatAfter, params.RepeatMode = repeat.After, repeat.Mode
	if req.DueDate != "" {
		due, err := dayInput(req.DueDate, h.loc)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid due date")
			return
		}
		params.DueDate = time.Date(due.Year(), due.Month(), due.Day(), 23, 59, 59, 0, h.loc).Format(time.RFC3339)
	}
	if req.StartDate != "" {
		start, err := dayInput(req.StartDate, h.loc)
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

	h.hub.Broadcast("tasks_updated", nil)
	writeJSON(w, http.StatusCreated, map[string]int64{"id": taskID})
}

// canCheckOff decides who may tick an item. Kids tick their own chores. Adults
// and shared screens tick anyone's, unless an override takes that away.
func canCheckOff(user *auth.UserInfo, ownerID, ownerRole string) bool {
	if ownerRole == "kid" {
		return auth.HasPermission(user, "chores.complete") && (user.Role != "kid" || user.MemberID == ownerID)
	}
	return auth.HasPermission(user, "tasks.complete")
}

func (h *TasksHandler) Complete(w http.ResponseWriter, r *http.Request) {
	change, ok := h.pastDay(w, r, true)
	if !ok {
		return
	}
	if change == nil {
		change = h.checkOff.Complete
	}
	result, ok := h.tap(w, r, change)
	if !ok {
		return
	}
	response := map[string]any{"status": "completed"}
	if result.PayoutFailed {
		response["payoutFailed"] = true
	}
	if result.Payout != nil {
		response["payout"] = result.Payout
	}
	writeJSON(w, http.StatusOK, response)
}

func (h *TasksHandler) Uncomplete(w http.ResponseWriter, r *http.Request) {
	change, ok := h.pastDay(w, r, false)
	if !ok {
		return
	}
	if change == nil {
		change = h.checkOff.Uncomplete
	}
	if _, ok := h.tap(w, r, change); ok {
		writeJSON(w, http.StatusOK, map[string]string{"status": "uncompleted"})
	}
}

type tapChange = func(context.Context, service.CheckOff, time.Time) (service.CheckOffResult, error)

// pastDay gives the change for a request that names a day that is over. It gives
// nil for the usual tap, and answers itself when the person may not do this.
func (h *TasksHandler) pastDay(w http.ResponseWriter, r *http.Request, done bool) (tapChange, bool) {
	var req struct {
		Date string `json:"date"`
	}
	// The usual tap may come without a body.
	if readJSON(r, &req) != nil || req.Date == "" {
		return nil, true
	}
	if user := auth.UserFromContext(r.Context()); user == nil || user.Role != "admin" && user.Role != "parent" {
		writeError(w, http.StatusForbidden, "only an adult can correct a day that is over")
		return nil, false
	}
	return func(ctx context.Context, tap service.CheckOff, now time.Time) (service.CheckOffResult, error) {
		return h.checkOff.Correct(ctx, tap, req.Date, done, now)
	}, true
}

// tap ticks or unticks an item, tells the other screens, and answers problems itself.
func (h *TasksHandler) tap(w http.ResponseWriter, r *http.Request, change tapChange) (service.CheckOffResult, bool) {
	taskID, err := strconv.ParseInt(chi.URLParam(r, "taskId"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid task ID")
		return service.CheckOffResult{}, false
	}
	user := auth.UserFromContext(r.Context())
	if user == nil {
		writeError(w, http.StatusUnauthorized, "authentication required")
		return service.CheckOffResult{}, false
	}
	result, err := change(r.Context(), service.CheckOff{
		FamilyID: user.FamilyID, TaskID: taskID,
		May: func(ownerID, ownerRole string) bool { return canCheckOff(user, ownerID, ownerRole) },
	}, time.Now())
	var notNow service.NotNow
	switch {
	case err == nil:
	case errors.As(err, &notNow):
		writeError(w, http.StatusConflict, notNow.Error())
	case errors.Is(err, service.ErrTaskNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, service.ErrNotYourList):
		writeError(w, http.StatusForbidden, err.Error())
	default:
		logs.Warnf("check off %d: %v", taskID, err)
		writeError(w, http.StatusBadGateway, "could not save this, so try again")
	}
	if result.CashChanged {
		broadcastCashAccounts(h.hub, h.cash)
	}
	if result.Changed && result.IsChore {
		h.hub.Broadcast("chore_templates_updated", nil)
	} else if result.Changed {
		h.hub.Broadcast("tasks_updated", nil)
	}
	return result, err == nil
}

// adultTask loads a task that belongs to an adult in this family. Kids' items
// are chores and are edited through chore templates.
func (h *TasksHandler) adultTask(w http.ResponseWriter, r *http.Request) (*service.VikunjaTask, bool) {
	id, err := strconv.ParseInt(chi.URLParam(r, "taskId"), 10, 64)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid task ID")
		return nil, false
	}
	task, err := h.vikunja.GetTask(r.Context(), id)
	if err != nil || task == nil {
		writeError(w, http.StatusNotFound, "task not found")
		return nil, false
	}
	_, role, err := h.activity.MemberForProject(auth.UserFromContext(r.Context()).FamilyID, task.ProjectID)
	if err != nil {
		writeError(w, http.StatusNotFound, "task not found")
		return nil, false
	}
	if role == "kid" {
		writeError(w, http.StatusConflict, "edit this on the Chores page")
		return nil, false
	}
	return task, true
}

func (h *TasksHandler) Update(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Title   string  `json:"title"`
		DueDate *string `json:"dueDate"`
		Repeat  *string `json:"repeat"`
	}
	if err := readJSON(r, &req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if err := cleanTitle(&req.Title, "a title"); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	task, ok := h.adultTask(w, r)
	if !ok {
		return
	}
	var due *string
	if req.DueDate != nil {
		value := ""
		if *req.DueDate != "" {
			day, err := dayInput(*req.DueDate, h.loc)
			if err != nil {
				writeError(w, http.StatusBadRequest, "invalid due date")
				return
			}
			value = time.Date(day.Year(), day.Month(), day.Day(), 23, 59, 59, 0, h.loc).Format(time.RFC3339)
			if start, err := time.Parse(time.RFC3339, task.StartDate); err == nil && !start.IsZero() && start.After(day.AddDate(0, 0, 1)) {
				writeError(w, http.StatusBadRequest, "the due date is before this task starts")
				return
			}
		}
		due = &value
	}
	var repeat *service.TaskRepeat
	if req.Repeat != nil {
		parsed, err := service.ParseTaskRepeat(*req.Repeat)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		repeat = &parsed
	}
	if err := h.vikunja.EditTask(r.Context(), task.ID, req.Title, due, repeat); err != nil {
		logs.Warnf("edit task %d: %v", task.ID, err)
		writeError(w, http.StatusBadGateway, "could not save this task")
		return
	}
	h.hub.Broadcast("tasks_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "updated"})
}

func (h *TasksHandler) Delete(w http.ResponseWriter, r *http.Request) {
	task, ok := h.adultTask(w, r)
	if !ok {
		return
	}
	if err := h.vikunja.DeleteTask(r.Context(), task.ID); err != nil {
		logs.Warnf("delete task %d: %v", task.ID, err)
		writeError(w, http.StatusBadGateway, "could not delete this task")
		return
	}
	h.hub.Broadcast("tasks_updated", nil)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}
