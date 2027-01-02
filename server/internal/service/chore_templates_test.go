package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
)

type mockVikunjaClient struct {
	createdTasks []CreateTaskParams
	deletedTasks []int64
	updatedTasks map[int64]string
	choreUpdates map[int64]ChoreTaskUpdate
	nextTaskID   int64
	projectTasks map[int64][]VikunjaTask
}

func (m *mockVikunjaClient) CreateTask(ctx context.Context, params CreateTaskParams) (int64, error) {
	m.createdTasks = append(m.createdTasks, params)
	m.nextTaskID++
	return m.nextTaskID, nil
}

func (m *mockVikunjaClient) UpdateChoreTask(_ context.Context, id int64, update ChoreTaskUpdate) (VikunjaTask, error) {
	if m.updatedTasks == nil {
		m.updatedTasks = make(map[int64]string)
	}
	m.updatedTasks[id] = update.Title
	if m.choreUpdates == nil {
		m.choreUpdates = make(map[int64]ChoreTaskUpdate)
	}
	m.choreUpdates[id] = update
	return VikunjaTask{ID: id, Title: update.Title, RepeatAfter: update.RepeatAfter, DueDate: update.DueDate}, nil
}

func (m *mockVikunjaClient) DeleteTask(ctx context.Context, taskID int64) error {
	m.deletedTasks = append(m.deletedTasks, taskID)
	return nil
}

func (m *mockVikunjaClient) GetTask(_ context.Context, id int64) (*VikunjaTask, error) {
	for projectID, tasks := range m.projectTasks {
		for _, task := range tasks {
			if task.ID == id {
				task.ProjectID = projectID
				return &task, nil
			}
		}
	}
	return nil, sql.ErrNoRows
}

func (m *mockVikunjaClient) GetTasksForProject(ctx context.Context, projectID int64) ([]VikunjaTask, error) {
	if m.projectTasks == nil {
		return []VikunjaTask{}, nil
	}
	return m.projectTasks[projectID], nil
}

func setupTemplateTest(t *testing.T) (*ChoreTemplateService, *mockVikunjaClient, *db.DB) {
	t.Helper()
	database, err := db.New(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	if err := database.Migrate(); err != nil {
		t.Fatal(err)
	}

	database.Exec(`INSERT INTO families (id, name) VALUES ('fam1', 'Rivera')`)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES ('kid1', 'Ivy', 'kid', '#ff0000', 'fam1', 100)`)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id, vikunja_project_id) VALUES ('kid2', 'Finn', 'kid', '#00ff00', 'fam1', 200)`)
	database.Exec(`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES ('acc1', 'kid1', 0)`)
	database.Exec(`INSERT INTO sanders_cash_accounts (id, member_id, balance) VALUES ('acc2', 'kid2', 0)`)

	mock := &mockVikunjaClient{}
	svc := NewChoreTemplateService(database, mock)

	t.Cleanup(func() { database.Close() })
	return svc, mock, database
}

func TestCreateTemplate_SingleAssignee(t *testing.T) {
	svc, mock, database := setupTemplateTest(t)

	tmpl, err := svc.CreateTemplate(context.Background(), CreateTemplateRequest{
		Title:           "Make your bed",
		Icon:            "🛏️",
		Recurrence:      "daily",
		RewardAmount:    5,
		AssignedMembers: []string{"kid1"},
	})
	if err != nil {
		t.Fatalf("CreateTemplate returned error: %v", err)
	}
	if tmpl.Title != "Make your bed" {
		t.Errorf("expected title 'Make your bed', got %s", tmpl.Title)
	}
	if tmpl.IsShared {
		t.Error("expected is_shared to be false for single assignee")
	}

	// Should have created 1 Vikunja task in kid1's project (ID 100)
	if len(mock.createdTasks) != 1 {
		t.Fatalf("expected 1 Vikunja task created, got %d", len(mock.createdTasks))
	}
	if mock.createdTasks[0].ProjectID != 100 {
		t.Errorf("expected task in project 100, got %d", mock.createdTasks[0].ProjectID)
	}
	if mock.createdTasks[0].Title != "Make your bed" {
		t.Errorf("expected task title 'Make your bed', got %s", mock.createdTasks[0].Title)
	}
	if mock.createdTasks[0].RepeatAfter != 86400 {
		t.Errorf("expected repeat_after 86400 for daily, got %d", mock.createdTasks[0].RepeatAfter)
	}
	if _, err := time.Parse(time.RFC3339, mock.createdTasks[0].DueDate); err != nil {
		t.Errorf("expected a valid due date for completion cutoff, got %q", mock.createdTasks[0].DueDate)
	}

	// Template should be persisted in DB
	var dbTitle string
	var dbMembers string
	database.QueryRow(`SELECT title, assigned_members FROM chore_templates WHERE id = ?`, tmpl.ID).Scan(&dbTitle, &dbMembers)
	if dbTitle != "Make your bed" {
		t.Errorf("expected DB title 'Make your bed', got %s", dbTitle)
	}
	var members []string
	json.Unmarshal([]byte(dbMembers), &members)
	if len(members) != 1 || members[0] != "kid1" {
		t.Errorf("expected assigned_members ['kid1'], got %v", members)
	}
}

func TestCreateTemplate_SharedChore(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)

	tmpl, err := svc.CreateTemplate(context.Background(), CreateTemplateRequest{
		Title:           "Clean game room",
		Icon:            "🧹",
		Recurrence:      "weekly",
		RewardAmount:    10,
		AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatalf("CreateTemplate returned error: %v", err)
	}
	if !tmpl.IsShared {
		t.Error("expected is_shared to be true for multiple assignees")
	}

	// Should have created 2 Vikunja tasks — one in each kid's project
	if len(mock.createdTasks) != 2 {
		t.Fatalf("expected 2 Vikunja tasks created, got %d", len(mock.createdTasks))
	}

	projectIDs := map[int64]bool{}
	for _, task := range mock.createdTasks {
		projectIDs[task.ProjectID] = true
		if task.RepeatAfter != 604800 {
			t.Errorf("expected repeat_after 604800 for weekly, got %d", task.RepeatAfter)
		}
		hasSharedLabel := false
		for _, l := range task.Labels {
			if l == "shared" {
				hasSharedLabel = true
			}
		}
		if !hasSharedLabel {
			t.Errorf("expected 'shared' label on task, got labels %v", task.Labels)
		}
	}
	if !projectIDs[100] || !projectIDs[200] {
		t.Errorf("expected tasks in projects 100 and 200, got %v", projectIDs)
	}
}

func TestListTemplatesWithStatus_IncludesAdHocKidTasks(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	mock.projectTasks = map[int64][]VikunjaTask{
		100: {
			{ID: 55, Title: "Clean your room", ProjectID: 100},
			{ID: 56, Title: "From a template", ProjectID: 100, Labels: []string{"template:abc"}},
		},
		200: {},
	}

	listed, err := svc.ListTemplatesWithStatus(context.Background())
	if err != nil {
		t.Fatalf("ListTemplatesWithStatus returned error: %v", err)
	}
	if len(listed) != 1 {
		t.Fatalf("expected 1 ad-hoc chore, got %d", len(listed))
	}
	got := listed[0]
	if !got.IsAdHoc {
		t.Error("expected isAdHoc true")
	}
	if got.Title != "Clean your room" {
		t.Errorf("expected title 'Clean your room', got %s", got.Title)
	}
	if got.ID != "vikunja:55" {
		t.Errorf("expected id vikunja:55, got %s", got.ID)
	}
	if len(got.AssignedMembers) != 1 || got.AssignedMembers[0] != "kid1" {
		t.Errorf("expected assigned to kid1, got %v", got.AssignedMembers)
	}
	if len(got.Tasks) != 1 || got.Tasks[0].VikunjaTaskID != 55 {
		t.Errorf("expected task 55 on the chore, got %+v", got.Tasks)
	}
}

func TestTaskVisibleOnChoresOnlyOnTheDueDay(t *testing.T) {
	loc, err := time.LoadLocation("America/Chicago")
	if err != nil {
		t.Fatal(err)
	}
	due := time.Date(2026, time.November, 3, 18, 0, 0, 0, loc)
	task := VikunjaTask{DueDate: due.Format(time.RFC3339)}

	cases := []struct {
		name string
		now  time.Time
		want bool
	}{
		{"day before", time.Date(2026, time.November, 2, 12, 0, 0, 0, loc), false},
		{"due day", time.Date(2026, time.November, 3, 8, 0, 0, 0, loc), true},
		{"just before midnight", time.Date(2026, time.November, 3, 23, 59, 0, 0, loc), true},
		{"just after midnight", time.Date(2026, time.November, 4, 0, 1, 0, 0, loc), false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := taskVisibleOnChores(task, tc.now, loc); got != tc.want {
				t.Fatalf("visible = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestListTemplatesWithStatus_HidesFutureAdHocChores(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	now := time.Now().In(svc.loc)
	today := time.Date(now.Year(), now.Month(), now.Day(), 18, 0, 0, 0, svc.loc)
	tomorrow := today.AddDate(0, 0, 1)
	mock.projectTasks = map[int64][]VikunjaTask{
		100: {
			{ID: 55, Title: "Due today", ProjectID: 100, DueDate: today.Format(time.RFC3339)},
			{ID: 56, Title: "Due tomorrow", ProjectID: 100, DueDate: tomorrow.Format(time.RFC3339)},
		},
		200: {},
	}

	listed, err := svc.ListTemplatesWithStatus(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || listed[0].Title != "Due today" {
		t.Fatalf("listed chores = %+v, want only today's chore", listed)
	}
}

type dbTouchingVikunja struct {
	db    *db.DB
	inner *mockVikunjaClient
}

func (m *dbTouchingVikunja) CreateTask(ctx context.Context, params CreateTaskParams) (int64, error) {
	return m.inner.CreateTask(ctx, params)
}

func (m *dbTouchingVikunja) UpdateChoreTask(ctx context.Context, taskID int64, update ChoreTaskUpdate) (VikunjaTask, error) {
	return m.inner.UpdateChoreTask(ctx, taskID, update)
}

func (m *dbTouchingVikunja) DeleteTask(ctx context.Context, taskID int64) error {
	return m.inner.DeleteTask(ctx, taskID)
}

func (m *dbTouchingVikunja) GetTask(ctx context.Context, id int64) (*VikunjaTask, error) {
	return m.inner.GetTask(ctx, id)
}

func (m *dbTouchingVikunja) GetTasksForProject(ctx context.Context, projectID int64) ([]VikunjaTask, error) {
	var n int
	if err := m.db.QueryRow(`SELECT COUNT(*) FROM family_members`).Scan(&n); err != nil {
		return nil, err
	}
	return m.inner.GetTasksForProject(ctx, projectID)
}

func TestListTemplatesWithStatus_DoesNotDeadlockWhenVikunjaReadsDB(t *testing.T) {
	_, mock, database := setupTemplateTest(t)
	mock.projectTasks = map[int64][]VikunjaTask{
		100: {{ID: 55, Title: "Clean your room", ProjectID: 100}},
	}
	svc := NewChoreTemplateService(database, &dbTouchingVikunja{db: database, inner: mock})

	done := make(chan error, 1)
	go func() {
		_, err := svc.ListTemplatesWithStatus(context.Background())
		done <- err
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("ListTemplatesWithStatus returned error: %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("deadlocked: Vikunja DB read while kid query was still open")
	}
}

func TestUpdateChoreReassignsVikunjaTask(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	ctx := context.Background()
	chore, err := svc.CreateTemplate(ctx, CreateTemplateRequest{Title: "Sweep", AssignedMembers: []string{"kid1"}})
	if err != nil {
		t.Fatal(err)
	}
	mock.projectTasks = map[int64][]VikunjaTask{
		100: {
			{ID: 101, Title: "Sweep", Labels: []string{chore.VikunjaLabel}},
			{ID: 102, Title: "Sweep", Labels: []string{chore.VikunjaLabel}, Done: true},
			{ID: 103, Title: "Unrelated"},
		},
	}
	request := CreateTemplateRequest{Title: "Sweep the kitchen", Icon: "🧹", Recurrence: "weekly", AssignedMembers: []string{"kid2"}}
	updated, err := svc.UpdateTemplate(ctx, chore.ID, "fam1", request)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Title != request.Title || len(updated.AssignedMembers) != 1 || updated.AssignedMembers[0] != "kid2" {
		t.Fatalf("wrong chore assignment: %+v", updated)
	}
	if len(mock.createdTasks) != 2 || mock.createdTasks[1].ProjectID != 200 || mock.createdTasks[1].RepeatAfter != 604800 {
		t.Fatalf("wrong Vikunja assignment: %+v", mock.createdTasks)
	}
	if len(mock.deletedTasks) != 1 || mock.deletedTasks[0] != 101 {
		t.Fatalf("wrong tasks removed: %v", mock.deletedTasks)
	}
}

func TestEditImportedVikunjaChore(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	ctx := context.Background()
	mock.projectTasks = map[int64][]VikunjaTask{100: {{ID: 42, Title: "Sweep", Recurring: true, RepeatAfter: 86400}}}
	updated, err := svc.UpdateTemplate(ctx, "vikunja:42", "fam1", CreateTemplateRequest{
		Title: "Sweep the kitchen", Icon: "🧹", Recurrence: "daily", AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if mock.updatedTasks[42] != updated.Title || len(mock.createdTasks) != 1 || mock.createdTasks[0].ProjectID != 200 {
		t.Fatalf("wrong task update or assignment: %v %+v", mock.updatedTasks, mock.createdTasks)
	}
	chores, err := svc.ListTemplatesWithStatus(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(chores) != 1 || chores[0].IsAdHoc || chores[0].Icon != "🧹" || chores[0].Tasks[0].VikunjaTaskID != 42 {
		t.Fatalf("adopted task rendered incorrectly: %+v", chores)
	}
}

func TestRemoveImportedChoreFromHorizon(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	ctx := context.Background()
	mock.projectTasks = map[int64][]VikunjaTask{100: {{ID: 42, Title: "Clean the bathroom"}}}
	if err := svc.DeleteTemplate(ctx, "vikunja:42", "fam1"); err != nil {
		t.Fatal(err)
	}
	listed, err := svc.ListTemplatesWithStatus(ctx)
	if err != nil || len(listed) != 0 || len(mock.deletedTasks) != 0 {
		t.Fatalf("remove should hide the imported chore while retaining the original: %+v %v", listed, err)
	}
}

func TestChoreScheduleLabelsDescribeVikunjaRepeatRules(t *testing.T) {
	for _, tc := range []struct {
		task  VikunjaTask
		label string
	}{
		{VikunjaTask{}, "One-time"},
		{VikunjaTask{RepeatAfter: 86400}, "Daily"},
		{VikunjaTask{RepeatAfter: 1}, "Daily"},
		{VikunjaTask{RepeatAfter: 7}, "Weekly"},
		{VikunjaTask{RepeatAfter: 604800}, "Weekly"},
		{VikunjaTask{RepeatAfter: 1440 * 60, RepeatMode: vikunjaRepeatFromCompletion}, "Every 1 day after completion"},
		{VikunjaTask{RepeatAfter: 3600 * 23}, "Every 23 hours"},
		{VikunjaTask{RepeatAfter: 86400, RepeatMode: VikunjaMonthlyRepeatMode}, "Monthly"},
	} {
		if got := choreScheduleLabel(tc.task); got != tc.label {
			t.Errorf("schedule label = %q, want %q", got, tc.label)
		}
	}
}

func TestChoreDayKeepsBothChildrenAndEarlierCheckoffs(t *testing.T) {
	svc, mock, database := setupTemplateTest(t)
	svc.loc = time.UTC
	ctx := context.Background()
	tmpl, err := svc.CreateTemplate(ctx, CreateTemplateRequest{
		Title: "Make the bed", Recurrence: "daily", AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatal(err)
	}

	today, err := svc.ParseDay(time.Now().UTC().Format(time.DateOnly))
	if err != nil {
		t.Fatal(err)
	}
	date := func(offset int) string { return today.AddDate(0, 0, offset).Format(time.RFC3339) }
	first := VikunjaTask{ID: 1, ProjectID: 100, Title: tmpl.Title, Recurring: true, RepeatAfter: 86400, DueDate: date(-2), CreatedAt: date(-3)}
	second := first
	second.ID, second.ProjectID = 2, 200

	advanced := first
	advanced.DueDate = date(-1)
	if err := SaveRecurringCompletion(database, "kid1", first, advanced, today.AddDate(0, 0, -2).Format(time.DateOnly), today.AddDate(0, 0, -2).Format(time.DateOnly), today.AddDate(0, 0, -2), true); err != nil {
		t.Fatal(err)
	}
	latest := advanced
	latest.DueDate = date(2) // Vikunja's latest due date has moved ahead of the calendar schedule.
	if err := SaveRecurringCompletion(database, "kid1", advanced, latest, today.AddDate(0, 0, -1).Format(time.DateOnly), today.AddDate(0, 0, -1).Format(time.DateOnly), today.AddDate(0, 0, -1), true); err != nil {
		t.Fatal(err)
	}

	mock.projectTasks = map[int64][]VikunjaTask{100: {latest}, 200: {second}}
	for _, offset := range []int{-2, -1, 0, 1} {
		listed, err := svc.ListTemplatesForDay(ctx, today.AddDate(0, 0, offset))
		if err != nil {
			t.Fatal(err)
		}
		if len(listed) != 1 || listed[0].ID != tmpl.ID || !listed[0].IsShared || len(listed[0].Tasks) != 2 {
			t.Fatalf("day %+d should contain the shared chore for both kids, got %+v", offset, listed)
		}
		if listed[0].Tasks[0].Done != (offset < 0) || listed[0].Tasks[1].Done {
			t.Fatalf("day %+d has wrong completion status: %+v", offset, listed[0].Tasks)
		}
	}
	if err := RemoveRecurringCompletion(database, "kid1", first.ID); err != nil {
		t.Fatal(err)
	}
	for _, offset := range []int{-2, -1} {
		listed, err := svc.ListTemplatesForDay(ctx, today.AddDate(0, 0, offset))
		if err != nil {
			t.Fatal(err)
		}
		if len(listed) != 1 || len(listed[0].Tasks) != 2 || listed[0].Tasks[0].Done != (offset == -2) {
			t.Fatalf("undo should remove only the latest completion, got %+v for day %+d", listed, offset)
		}
	}
}

func TestChoreCloneInAnotherKidsProjectKeepsItsOwnSchedule(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	svc.loc = time.UTC
	ctx := context.Background()
	tmpl, err := svc.CreateTemplate(ctx, CreateTemplateRequest{
		Title: "Pack backpack", AssignedMembers: []string{"kid1"},
	})
	if err != nil {
		t.Fatal(err)
	}
	tomorrow := time.Now().UTC().AddDate(0, 0, 1)
	lastWeek := tomorrow.AddDate(0, 0, -7).Format(time.RFC3339)
	mock.projectTasks = map[int64][]VikunjaTask{
		200: {{ID: 12, ProjectID: 200, Title: tmpl.Title, CreatedAt: lastWeek,
			Recurring: true, RepeatAfter: 604800, Labels: []string{tmpl.VikunjaLabel}}},
	}
	listed, err := svc.ListTemplatesForDay(ctx, tomorrow)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 1 || !listed[0].IsAdHoc || listed[0].Tasks[0].MemberID != "kid2" {
		t.Fatalf("expected the cloned weekly chore for kid2, got %+v", listed)
	}
}

func TestSavingDailyChoreRepairsCompletedOneTimeTaskAndMissingCopy(t *testing.T) {
	svc, mock, database := setupTemplateTest(t)
	svc.loc = time.UTC
	ctx := context.Background()
	now := time.Now().UTC()
	task := VikunjaTask{ID: 55, ProjectID: 100, Title: "Clean your room", Done: true,
		DueDate: now.Format(time.RFC3339), DoneAt: now.Format(time.RFC3339)}
	mock.projectTasks = map[int64][]VikunjaTask{100: {task}}
	mock.nextTaskID = 55
	_, err := database.Exec(`INSERT INTO chore_templates (id, title, recurrence, assigned_members, vikunja_label)
		VALUES ('vikunja:55', 'Clean your room', 'daily', '["kid1","kid2"]', 'template:vikunja:55')`)
	if err != nil {
		t.Fatal(err)
	}
	detail, err := svc.ChoreHistory(ctx, "fam1", "vikunja:55", now)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.ContainsFunc(detail.Chore.Assignments, func(a ChoreHistoryAssignment) bool {
		return a.MemberID == "kid1" && a.ScheduleMismatch
	}) || !slices.ContainsFunc(detail.Chore.Assignments, func(a ChoreHistoryAssignment) bool {
		return a.MemberID == "kid2" && a.State == "Missing task" && a.TaskID == 0
	}) {
		t.Fatalf("management did not diagnose the live mismatch: %+v", detail.Chore.Assignments)
	}
	_, err = svc.UpdateTemplate(ctx, "vikunja:55", "fam1", CreateTemplateRequest{
		Title: task.Title, Recurrence: "daily", AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	update := mock.choreUpdates[55]
	tomorrow := now.AddDate(0, 0, 1)
	due, err := time.Parse(time.RFC3339, update.DueDate)
	if err != nil || !update.Reopen || update.RepeatAfter != 86400 || due.Format(time.DateOnly) != tomorrow.Format(time.DateOnly) {
		t.Fatalf("expected daily repair starting tomorrow after today's check-off, got %+v", update)
	}
	if len(mock.createdTasks) != 1 || mock.createdTasks[0].ProjectID != 200 || mock.createdTasks[0].RepeatAfter != 86400 {
		t.Fatalf("expected one replacement daily task for the second child, got %+v", mock.createdTasks)
	}
	task.Done, task.Recurring, task.RepeatAfter, task.DueDate = false, true, 86400, update.DueDate
	mock.projectTasks[100] = []VikunjaTask{task}
	mock.projectTasks[200] = []VikunjaTask{{ID: 56, ProjectID: 200, Title: task.Title, Recurring: true, RepeatAfter: 86400,
		DueDate: mock.createdTasks[0].DueDate}}
	for _, day := range []time.Time{now, tomorrow} {
		listed, err := svc.ListTemplatesForDay(ctx, day)
		if err != nil {
			t.Fatal(err)
		}
		if len(listed) != 1 || len(listed[0].Tasks) != 2 || listed[0].Tasks[0].Done != day.Equal(now) || listed[0].Tasks[1].Done {
			t.Fatalf("unexpected chores after repair for %s: %+v", day.Format(time.DateOnly), listed)
		}
	}
}

func TestReconcileSchedulesRepairsDriftForOneChild(t *testing.T) {
	svc, mock, _ := setupTemplateTest(t)
	svc.loc = time.UTC
	ctx := context.Background()
	_, err := svc.CreateTemplate(ctx, CreateTemplateRequest{
		Title: "Clean your room", Recurrence: "daily", AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	first := VikunjaTask{ID: 1, ProjectID: 100, Title: "Clean your room", Recurring: true,
		RepeatAfter: 86400, DueDate: now.Format(time.RFC3339)}
	second := VikunjaTask{ID: 2, ProjectID: 200, Title: first.Title, DueDate: first.DueDate}
	unrelated := VikunjaTask{ID: 3, ProjectID: 200, Title: first.Title, DueDate: first.DueDate}
	mock.projectTasks = map[int64][]VikunjaTask{100: {first}, 200: {second, unrelated}}
	changed, err := svc.ReconcileSchedules(ctx)
	if err != nil || !changed || len(mock.choreUpdates) != 1 || mock.choreUpdates[2].RepeatAfter != 86400 {
		t.Fatalf("expected only the linked copy to be repaired, got %+v (%t, %v)", mock.choreUpdates, changed, err)
	}
	second.Recurring, second.RepeatAfter = true, 86400
	mock.projectTasks[200][0] = second
	changed, err = svc.ReconcileSchedules(ctx)
	if err != nil || changed {
		t.Fatalf("aligned schedules should not be rewritten: %t, %v", changed, err)
	}
	listed, err := svc.ListTemplatesForDay(ctx, now.AddDate(0, 0, 1))
	if err != nil || len(listed) != 1 || len(listed[0].Tasks) != 2 || listed[0].ScheduleLabel != "Daily" {
		t.Fatalf("expected both children on tomorrow's daily chore, got %+v (%v)", listed, err)
	}
}
