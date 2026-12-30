package service

import (
	"context"
	"testing"
	"time"
)

func balanceOf(t *testing.T, cash *SandersCashService, memberID string) int {
	t.Helper()
	account, err := cash.GetAccount(memberID)
	if err != nil {
		t.Fatal(err)
	}
	var sum int
	if err := cash.db.QueryRow(`SELECT COALESCE(SUM(amount), 0) FROM sanders_cash_transactions WHERE account_id = ?`, account.ID).Scan(&sum); err != nil {
		t.Fatal(err)
	}
	if sum != account.Balance {
		t.Fatalf("balance %d does not match its history %d", account.Balance, sum)
	}
	return account.Balance
}

func TestRecurringChorePaysEachDayOnceAndUndoTakesItBack(t *testing.T) {
	_, _, database := setupPollerTest(t)
	cash, ctx := NewSandersCashService(database), context.Background()
	ref := ChoreCompletionRef{MemberID: "kid1", TaskID: 10, Title: "Make your bed", Labels: []string{"template:tmpl1"}, DateKey: "2026-12-28", Recurring: true}
	pay := func(want int) {
		t.Helper()
		payout, err := cash.PayChore(ctx, ref)
		if err != nil {
			t.Fatal(err)
		}
		if got := payout; (got == nil) != (want == 0) || (got != nil && got.Amount != want) {
			t.Fatalf("payout = %+v, want %d", got, want)
		}
	}
	pay(5)
	pay(0) // Same day again.
	ref.DateKey = "2026-12-29"
	pay(5)
	if got := balanceOf(t, cash, "kid1"); got != 10 {
		t.Fatalf("two days should pay twice, balance %d", got)
	}
	if reversed, err := cash.ReverseChorePayout(ctx, ref); err != nil || reversed != 5 {
		t.Fatalf("undo = %d, %v", reversed, err)
	}
	if reversed, _ := cash.ReverseChorePayout(ctx, ref); reversed != 0 {
		t.Fatal("undoing twice must not take money twice")
	}
	if got := balanceOf(t, cash, "kid1"); got != 5 {
		t.Fatalf("undo should leave yesterday's pay alone, balance %d", got)
	}
	pay(5)
}

func TestOneTimeChorePaidInAppIsNotPaidAgainByPoller(t *testing.T) {
	poller, mock, database := setupPollerTest(t)
	cash, ctx := NewSandersCashService(database), context.Background()
	ref := ChoreCompletionRef{MemberID: "kid1", TaskID: 10, Title: "Make your bed", Labels: []string{"template:tmpl1"}, DateKey: "2026-12-28"}
	if payout, err := cash.PayChore(ctx, ref); err != nil || payout == nil || payout.Balance != 5 {
		t.Fatalf("payout = %+v, %v", payout, err)
	}
	mock.tasksByProject[100] = []CompletedTask{{ID: 10, Title: "Make your bed", DoneAt: "2026-12-28T10:00:00Z", Labels: ref.Labels}}
	if paid, err := poller.Poll(ctx); err != nil || paid {
		t.Fatalf("poller paid again: %v, %v", paid, err)
	}
	if reversed, err := cash.ReverseChorePayout(ctx, ref); err != nil || reversed != 5 {
		t.Fatalf("undo = %d, %v", reversed, err)
	}
	if got := balanceOf(t, cash, "kid1"); got != 0 {
		t.Fatalf("balance %d after undo", got)
	}
}

func TestChoresPaidBeforeTheLedgerAreLeftAlone(t *testing.T) {
	_, _, database := setupPollerTest(t)
	cash, ctx := NewSandersCashService(database), context.Background()
	database.Exec(`INSERT INTO chore_completion_log (id, vikunja_task_id, template_id, member_id) VALUES ('old', 10, 'tmpl1', 'kid1')`)
	ref := ChoreCompletionRef{MemberID: "kid1", TaskID: 10, Labels: []string{"template:tmpl1"}, DateKey: "2026-12-28"}
	if reversed, err := cash.ReverseChorePayout(ctx, ref); err != nil || reversed != 0 {
		t.Fatalf("undo = %d, %v", reversed, err)
	}
	if payout, err := cash.PayChore(ctx, ref); err != nil || payout != nil {
		t.Fatalf("an already paid chore paid again: %+v, %v", payout, err)
	}
}

func TestRedemptionsMoveMoneyOnceAndCannotOverspend(t *testing.T) {
	_, _, database := setupPollerTest(t)
	cash, rewards := NewSandersCashService(database), NewRewardsService(database)
	database.Exec(`INSERT INTO family_members (id, name, role, color, family_id) VALUES ('mom', 'Mom', 'parent', '#fff', 'fam1')`)
	if _, err := cash.CreateTransaction("acc1", 1000, "earn", "Birthday", "mom", "", time.Time{}); err != nil {
		t.Fatal(err)
	}
	reward, err := rewards.CreateReward("Movie night", "", 600, "", "")
	if err != nil {
		t.Fatal(err)
	}
	first, err := rewards.RequestRedemption(reward.ID, "kid1", "kid1", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rewards.RequestRedemption(reward.ID, "kid1", "kid1", ""); err == nil {
		t.Fatal("a second request promised money that is already waiting")
	}
	dearer := 900
	if err := rewards.UpdateReward(reward.ID, nil, nil, &dearer, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := rewards.ResolveRedemption(first.ID, "nobody", "approved"); err == nil {
		t.Fatal("an unknown approver should fail")
	}
	if got := balanceOf(t, cash, "kid1"); got != 1000 {
		t.Fatalf("a failed approval took money: %d", got)
	}
	if err := rewards.ResolveRedemption(first.ID, "mom", "approved"); err != nil {
		t.Fatal(err)
	}
	if err := rewards.ResolveRedemption(first.ID, "mom", "approved"); err == nil {
		t.Fatal("approved twice")
	}
	if got := balanceOf(t, cash, "kid1"); got != 400 {
		t.Fatalf("balance %d, want the requested price of 600 taken once", got)
	}
	if err := rewards.DeleteReward(reward.ID); err != nil {
		t.Fatal(err)
	}
	if past, err := rewards.ListRedemptions("approved"); err != nil || len(past) != 1 || past[0].RewardCost != 600 {
		t.Fatalf("history lost after retiring a reward: %+v, %v", past, err)
	}
}

func TestInsightsCountWeeksAndStreaks(t *testing.T) {
	_, _, database := setupPollerTest(t)
	cash := NewSandersCashService(database)
	now := time.Date(2026, 12, 29, 9, 0, 0, 0, time.UTC)
	for date, amount := range map[string]int{"2026-12-29": 100, "2026-12-23": 50, "2026-12-22": 7} {
		day, _ := time.Parse(time.DateOnly, date)
		if _, err := cash.CreateTransaction("acc1", amount, "earn", "x", "", "", day.Add(12*time.Hour)); err != nil {
			t.Fatal(err)
		}
	}
	for day, done := range map[string]int{"2026-12-29": 1, "2026-12-28": 2, "2026-12-26": 2, "2026-12-25": 1, "2026-12-24": 2} {
		database.Exec(`INSERT INTO work_activity_daily (family_id, member_id, kind, date_key, total, completed) VALUES ('fam1', 'kid1', 'chore', ?, 2, ?)`, day, done)
	}
	got, err := cash.Insights(context.Background(), now)
	if err != nil || len(got) != 1 {
		t.Fatalf("insights = %+v, %v", got, err)
	}
	if i := got[0]; i.EarnedThisWeek != 150 || i.WeeklyEarned[6] != 7 || i.Lifetime != 157 || i.ChoreStreak != 2 {
		t.Fatalf("insight = %+v", i)
	}
}
