package service

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"
)

func TestChoreManagementHistoryIncludesArchivedCheckoffsAndScopesFamily(t *testing.T) {
	svc, mock, database := setupTemplateTest(t)
	svc.loc = time.UTC
	ctx := context.Background()
	tmpl, err := svc.CreateTemplate(ctx, CreateTemplateRequest{
		Title: "Feed the dog", AssignedMembers: []string{"kid1", "kid2"},
	})
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	yesterday := now.AddDate(0, 0, -1)
	older := now.AddDate(0, 0, -30)
	first := VikunjaTask{ID: 1, ProjectID: 100, Title: tmpl.Title, Recurring: true, RepeatAfter: 86400,
		CreatedAt: older.Format(time.RFC3339), DueDate: yesterday.Format(time.RFC3339)}
	second := first
	second.ID, second.ProjectID = 2, 200
	advanced := first
	advanced.DueDate = now.Format(time.RFC3339)

	if err := SaveRecurringCompletion(database, "kid1", first, advanced, yesterday.Format(time.DateOnly), yesterday.Format(time.DateOnly), now, true); err != nil {
		t.Fatal(err)
	}
	mock.projectTasks = map[int64][]VikunjaTask{100: {advanced}, 200: {second}}
	detail, err := svc.ChoreHistory(ctx, "fam1", tmpl.ID, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if len(detail.Chore.Assignments) != 2 || detail.PreviousEnd != older.Format(time.DateOnly) {
		t.Fatalf("unexpected assignments or older page: %+v", detail)
	}
	want := map[string]string{"kid1": "done", "kid2": "unrecorded"}
	for _, entry := range detail.Entries {
		if entry.Date != yesterday.Format(time.DateOnly) {
			continue
		}
		if entry.Status != want[entry.MemberID] || (entry.MemberID == "kid1" && entry.CompletedAt != now.Format(time.RFC3339Nano)) {
			t.Fatalf("unexpected history entry: %+v", entry)
		}
		delete(want, entry.MemberID)
	}
	if len(want) != 0 {
		t.Fatalf("missing statuses: %v", want)
	}

	if err := svc.DeleteTemplate(ctx, tmpl.ID, "fam1"); err != nil {
		t.Fatal(err)
	}
	mock.projectTasks = nil
	detail, err = svc.ChoreHistory(ctx, "fam1", tmpl.ID, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	if detail.Chore.Active || len(detail.Entries) != 1 || detail.Entries[0].Status != "done" {
		t.Fatalf("archived chore should retain its check-off without a live task: %+v", detail)
	}
	if _, err := svc.ChoreHistory(ctx, "another-family", tmpl.ID, time.Time{}); !errors.Is(err, sql.ErrNoRows) {
		t.Fatalf("expected a family-scoped not found error, got %v", err)
	}
}
