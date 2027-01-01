package service

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

// Lists and tasks kept in this app are numbered from here, far above anything a
// Vikunja server hands out. The number alone says where a task lives, so a
// household can connect Vikunja later without the two being mixed up.
const firstLocalTaskID int64 = 1 << 40

func isLocalTaskID(id int64) bool { return id >= firstLocalTaskID }

// taskStore keeps chores and tasks for households without a Vikunja server. It
// answers the few Vikunja requests this app makes, so everything above
// VikunjaService works the same with either.
type taskStore struct {
	db  *db.DB
	loc *time.Location
}

var taskStorePath = regexp.MustCompile(`^/api/v1/(projects|tasks)(?:/(\d+))?(/tasks)?(?:\?.*)?$`)

// taskPathID is the project or task a request names, or 0 when it names none.
func taskPathID(path string) int64 {
	match := taskStorePath.FindStringSubmatch(path)
	if match == nil {
		return 0
	}
	id, _ := strconv.ParseInt(match[2], 10, 64)
	return id
}

func (s *taskStore) do(ctx context.Context, method, path string, body []byte) (*http.Response, error) {
	match := taskStorePath.FindStringSubmatch(path)
	if match == nil {
		return nil, fmt.Errorf("the built-in task list cannot answer %s %s", method, path)
	}
	id := taskPathID(path)
	var result any
	var err error
	switch request := method + " " + match[1] + match[3]; {
	case request == "GET projects":
		result, err = s.lists(ctx)
	case request == "PUT projects":
		result, err = s.createList(ctx, body)
	case request == "POST projects" && id > 0:
		result, err = s.renameList(ctx, id, body)
	case request == "DELETE projects" && id > 0:
		result, err = s.remove(ctx, "task_lists", id)
	case request == "GET projects/tasks":
		result, err = s.tasks(ctx, "list_id = ? AND (? = FALSE OR done) ORDER BY done_at DESC, id", id, strings.Contains(path, "filter_done=true"))
	case request == "PUT projects/tasks":
		result, err = s.createTask(ctx, id, body)
	case request == "GET tasks" && id == 0:
		result, err = s.tasks(ctx, "TRUE ORDER BY id")
	case request == "GET tasks":
		result, err = s.task(ctx, id)
	case request == "POST tasks" && id > 0:
		result, err = s.updateTask(ctx, id, body)
	case request == "DELETE tasks" && id > 0:
		result, err = s.remove(ctx, "task_items", id)
	default:
		return nil, fmt.Errorf("the built-in task list cannot answer %s %s", method, path)
	}
	status := http.StatusOK
	if err == sql.ErrNoRows {
		status, result = http.StatusNotFound, map[string]string{"message": "not found"}
	} else if err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: status, Header: http.Header{}, Body: io.NopCloser(bytes.NewReader(encoded))}, nil
}

func (s *taskStore) lists(ctx context.Context) ([]vikunjaProject, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, title FROM task_lists ORDER BY id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	lists := []vikunjaProject{}
	for rows.Next() {
		var list vikunjaProject
		if err := rows.Scan(&list.ID, &list.Title); err != nil {
			return nil, err
		}
		lists = append(lists, list)
	}
	return lists, rows.Err()
}

func (s *taskStore) createList(ctx context.Context, body []byte) (vikunjaProject, error) {
	var list vikunjaProject
	if err := json.Unmarshal(body, &list); err != nil {
		return list, err
	}
	err := s.db.QueryRowContext(ctx, `INSERT INTO task_lists (id, title)
		SELECT MAX(?, COALESCE(MAX(id), 0) + 1), ? FROM task_lists RETURNING id`, firstLocalTaskID, list.Title).Scan(&list.ID)
	return list, err
}

func (s *taskStore) renameList(ctx context.Context, id int64, body []byte) (vikunjaProject, error) {
	list := vikunjaProject{ID: id}
	if err := json.Unmarshal(body, &list); err != nil {
		return list, err
	}
	err := s.db.QueryRowContext(ctx, `UPDATE task_lists SET title = ? WHERE id = ? RETURNING id`, list.Title, id).Scan(&list.ID)
	return list, err
}

func (s *taskStore) remove(ctx context.Context, table string, id int64) (map[string]string, error) {
	err := s.db.QueryRowContext(ctx, `DELETE FROM `+table+` WHERE id = ? RETURNING id`, id).Scan(&id)
	return map[string]string{"message": "deleted"}, err
}

func (s *taskStore) tasks(ctx context.Context, where string, args ...any) ([]vikunjaAPITaskWithLabels, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, list_id, title, done, done_at, start_date, due_date, end_date,
		repeat_after, repeat_mode, reminders, labels, created_at FROM task_items WHERE `+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	tasks := []vikunjaAPITaskWithLabels{}
	for rows.Next() {
		var t vikunjaAPITaskWithLabels
		var reminders, labels string
		if err := rows.Scan(&t.ID, &t.ProjectID, &t.Title, &t.Done, &t.DoneAt, &t.StartDate, &t.DueDate, &t.EndDate,
			&t.RepeatAfter, &t.RepeatMode, &reminders, &labels, &t.CreatedAt); err != nil {
			return nil, err
		}
		t.Reminders = json.RawMessage(reminders)
		if err := json.Unmarshal([]byte(labels), &t.Labels); err != nil {
			return nil, err
		}
		tasks = append(tasks, t)
	}
	return tasks, rows.Err()
}

func (s *taskStore) task(ctx context.Context, id int64) (vikunjaAPITaskWithLabels, error) {
	tasks, err := s.tasks(ctx, "id = ?", id)
	if err == nil && len(tasks) == 0 {
		err = sql.ErrNoRows
	}
	if err != nil {
		return vikunjaAPITaskWithLabels{}, err
	}
	return tasks[0], nil
}

func (s *taskStore) createTask(ctx context.Context, listID int64, body []byte) (vikunjaAPITaskWithLabels, error) {
	var t vikunjaAPITaskWithLabels
	if err := json.Unmarshal(body, &t); err != nil {
		return t, err
	}
	labels, err := json.Marshal(t.Labels)
	if err != nil {
		return t, err
	}
	var id int64
	err = s.db.QueryRowContext(ctx, `INSERT INTO task_items
		(id, list_id, title, start_date, due_date, end_date, repeat_after, repeat_mode, labels, created_at, repeat_day)
		SELECT MAX(?, (SELECT COALESCE(MAX(id), 0) + 1 FROM task_items)), task_lists.id, ?, ?, ?, ?, ?, ?, ?, ?, ?
		FROM task_lists WHERE task_lists.id = ? RETURNING id`,
		firstLocalTaskID, t.Title, storedTaskDate(t.StartDate), storedTaskDate(t.DueDate), storedTaskDate(t.EndDate),
		t.RepeatAfter, t.RepeatMode, string(labels), time.Now().UTC().Format(time.RFC3339), s.monthDay(t.DueDate, 0), listID).Scan(&id)
	if err != nil {
		return t, err
	}
	return s.task(ctx, id)
}

// updateTask changes only the fields that were sent. Finishing a repeating task
// moves it to its next date instead of closing it.
func (s *taskStore) updateTask(ctx context.Context, id int64, body []byte) (vikunjaAPITaskWithLabels, error) {
	t, err := s.task(ctx, id)
	if err != nil {
		return t, err
	}
	wasDone, oldDue := t.Done, t.DueDate
	var repeatDay int
	if err := s.db.QueryRowContext(ctx, `SELECT repeat_day FROM task_items WHERE id = ?`, id).Scan(&repeatDay); err != nil {
		return t, err
	}
	if err := json.Unmarshal(body, &t); err != nil {
		return t, err
	}
	if t.DueDate != oldDue {
		repeatDay = s.monthDay(t.DueDate, repeatDay)
	}
	now := time.Now().In(s.loc)
	switch {
	case t.Done && !wasDone:
		t.DoneAt = now.Format(time.RFC3339)
		if t.RepeatAfter > 0 || t.RepeatMode == VikunjaMonthlyRepeatMode {
			t.Done = false
			s.moveToNextDate(&t, repeatDay, now)
		}
	case !t.Done && wasDone:
		t.DoneAt = ""
	}
	if len(t.Reminders) == 0 {
		t.Reminders = json.RawMessage("null")
	}
	if _, err := s.db.ExecContext(ctx, `UPDATE task_items SET title = ?, done = ?, done_at = ?, start_date = ?, due_date = ?,
		end_date = ?, repeat_after = ?, repeat_mode = ?, reminders = ?, repeat_day = ? WHERE id = ?`,
		t.Title, t.Done, t.DoneAt, storedTaskDate(t.StartDate), storedTaskDate(t.DueDate), storedTaskDate(t.EndDate),
		t.RepeatAfter, t.RepeatMode, string(t.Reminders), repeatDay, id); err != nil {
		return t, err
	}
	return s.task(ctx, id)
}

// monthDay is the day of the month a task keeps to. The last day of a shorter
// month does not replace a later day it was set to before.
func (s *taskStore) monthDay(due string, before int) int {
	date, err := time.Parse(time.RFC3339, storedTaskDate(due))
	if err != nil {
		return 0
	}
	date = date.In(s.loc)
	if date.Day() < before && date.AddDate(0, 0, 1).Day() == 1 {
		return before
	}
	return date.Day()
}

func (s *taskStore) moveToNextDate(t *vikunjaAPITaskWithLabels, repeatDay int, now time.Time) {
	dates := []*string{&t.DueDate, &t.StartDate, &t.EndDate}
	steps := 0
	for _, value := range dates {
		date, err := time.Parse(time.RFC3339, storedTaskDate(*value))
		if err != nil {
			continue
		}
		date = date.In(s.loc)
		monthDay := 0
		if value == &t.DueDate {
			monthDay = repeatDay
		}
		if steps == 0 {
			for steps = 1; !repeatedDate(date, t.RepeatAfter, t.RepeatMode, steps, monthDay).After(now); steps++ {
			}
		}
		*value = repeatedDate(date, t.RepeatAfter, t.RepeatMode, steps, monthDay).Format(time.RFC3339)
	}
}

// repeatedDate counts in whole days or months where it can, so a chore due at
// the end of the day stays there when the clocks change. monthDay brings a task
// for the 31st back to the 31st after a shorter month.
func repeatedDate(date time.Time, repeatAfter int64, mode, steps, monthDay int) time.Time {
	const day = 24 * 60 * 60
	switch {
	case mode == VikunjaMonthlyRepeatMode:
		month := time.Date(date.Year(), date.Month()+time.Month(steps), 1, 0, 0, 0, 0, date.Location())
		lastDay := month.AddDate(0, 1, -1).Day()
		return time.Date(month.Year(), month.Month(), min(max(date.Day(), monthDay), lastDay), date.Hour(), date.Minute(), date.Second(), 0, date.Location())
	case repeatAfter%day == 0:
		return date.AddDate(0, 0, steps*int(repeatAfter/day))
	default:
		return date.Add(time.Duration(steps) * time.Duration(repeatAfter) * time.Second)
	}
}

func storedTaskDate(date string) string {
	if date == vikunjaDateOrZero("") {
		return ""
	}
	return date
}

// MoveToVikunja copies a list kept in this app to a new Vikunja project under
// parentID and points the person, their chores and their history at the copies.
// The original stays in the database.
func (s *VikunjaService) MoveToVikunja(ctx context.Context, memberID, name string, listID, parentID int64) (err error) {
	tasks, err := s.local.tasks(ctx, "list_id = ? AND NOT done", listID)
	if err != nil {
		return err
	}
	projectID, err := s.CreateProject(ctx, name, parentID)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = s.DeleteProject(context.WithoutCancel(ctx), projectID)
		}
	}()
	if isLocalTaskID(projectID) {
		return fmt.Errorf("Vikunja is not connected")
	}
	moved := make(map[int64]int64, len(tasks))
	for _, t := range tasks {
		params := CreateTaskParams{ProjectID: projectID, Title: t.Title, StartDate: t.StartDate, DueDate: t.DueDate, RepeatAfter: t.RepeatAfter, RepeatMode: t.RepeatMode}
		for _, label := range t.Labels {
			params.Labels = append(params.Labels, label.Title)
		}
		if moved[t.ID], err = s.CreateTask(ctx, params); err != nil {
			return err
		}
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for from, to := range moved {
		for _, column := range []string{
			"chore_template_tasks SET vikunja_task_id", "recurring_task_completions SET task_id",
			"chore_occurrence_completions SET task_id", "chore_payouts SET task_id",
			"chore_completion_log SET vikunja_task_id",
		} {
			name := column[strings.LastIndex(column, " ")+1:]
			if _, err = tx.ExecContext(ctx, `UPDATE `+column+` = ? WHERE `+name+` = ?`, to, from); err != nil {
				return err
			}
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE family_members SET vikunja_project_id = ? WHERE id = ?`, projectID, memberID); err != nil {
		return err
	}
	return tx.Commit()
}
