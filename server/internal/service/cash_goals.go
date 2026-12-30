package service

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/google/uuid"
)

// CashGoal is something a kid is saving toward. Progress is the kid's balance,
// so money is never locked away in a goal.
type CashGoal struct {
	ID        string `json:"id"`
	MemberID  string `json:"memberId"`
	Name      string `json:"name"`
	Emoji     string `json:"emoji"`
	Target    int    `json:"target"`
	CreatedAt string `json:"createdAt"`
}

const maxGoalsPerKid = 6

func (s *SandersCashService) ListGoals(ctx context.Context) ([]CashGoal, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT g.id, g.member_id, g.name, g.emoji, g.target, g.created_at
		FROM cash_goals g JOIN family_members m ON m.id = g.member_id
		WHERE m.cash_enabled = TRUE ORDER BY g.target, g.created_at`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	goals := []CashGoal{}
	for rows.Next() {
		var g CashGoal
		if err := rows.Scan(&g.ID, &g.MemberID, &g.Name, &g.Emoji, &g.Target, &g.CreatedAt); err != nil {
			return nil, err
		}
		goals = append(goals, g)
	}
	return goals, rows.Err()
}

func (s *SandersCashService) CreateGoal(ctx context.Context, memberID, name, emoji string, target int) (*CashGoal, error) {
	var count int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM cash_goals WHERE member_id = ?`, memberID).Scan(&count); err != nil {
		return nil, err
	}
	if count >= maxGoalsPerKid {
		return nil, fmt.Errorf("finish or remove a goal first (up to %d at a time)", maxGoalsPerKid)
	}
	goal := CashGoal{ID: uuid.New().String(), MemberID: memberID, Name: name, Emoji: emoji, Target: target, CreatedAt: time.Now().UTC().Format(time.RFC3339)}
	_, err := s.db.ExecContext(ctx, `INSERT INTO cash_goals (id, member_id, name, emoji, target, created_at)
		SELECT ?, a.member_id, ?, ?, ?, ? FROM sanders_cash_accounts a WHERE a.member_id = ?`,
		goal.ID, name, emoji, target, goal.CreatedAt, memberID)
	return &goal, err
}

func (s *SandersCashService) GoalOwner(ctx context.Context, id string) (memberID string, err error) {
	err = s.db.QueryRowContext(ctx, `SELECT member_id FROM cash_goals WHERE id = ?`, id).Scan(&memberID)
	return
}

func (s *SandersCashService) DeleteGoal(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM cash_goals WHERE id = ?`, id)
	return err
}

// CashInsight is the recent story behind a kid's balance.
type CashInsight struct {
	MemberID       string `json:"memberId"`
	EarnedThisWeek int    `json:"earnedThisWeek"`
	SpentThisWeek  int    `json:"spentThisWeek"`
	Lifetime       int    `json:"lifetime"`
	WeeklyEarned   []int  `json:"weeklyEarned"` // Oldest first; the last entry is the current seven days.
	ChoreStreak    int    `json:"choreStreak"`
}

const insightWeeks = 8

func (s *SandersCashService) Insights(ctx context.Context, now time.Time) ([]CashInsight, error) {
	accounts, err := s.ListAccounts()
	if err != nil {
		return nil, err
	}
	index := make(map[string]int, len(accounts))
	insights := make([]CashInsight, len(accounts))
	for i, account := range accounts {
		index[account.MemberID] = i
		insights[i] = CashInsight{MemberID: account.MemberID, WeeklyEarned: make([]int, insightWeeks)}
	}

	if err := s.lifetimeEarned(ctx, index, insights); err != nil {
		return nil, err
	}
	if err := s.recentWeeks(ctx, now, index, insights); err != nil {
		return nil, err
	}

	for i := range insights {
		insights[i].EarnedThisWeek = insights[i].WeeklyEarned[insightWeeks-1]
		if insights[i].ChoreStreak, err = choreStreak(ctx, s, insights[i].MemberID, now.Format(time.DateOnly)); err != nil {
			return nil, err
		}
	}
	return insights, nil
}

func (s *SandersCashService) lifetimeEarned(ctx context.Context, index map[string]int, insights []CashInsight) error {
	rows, err := s.db.QueryContext(ctx, `SELECT a.member_id, SUM(t.amount)
		FROM sanders_cash_transactions t JOIN sanders_cash_accounts a ON a.id = t.account_id
		WHERE t.amount > 0 AND t.type = 'earn' GROUP BY a.member_id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var memberID string
		var total int
		if err := rows.Scan(&memberID, &total); err != nil {
			return err
		}
		if i, ok := index[memberID]; ok {
			insights[i].Lifetime = total
		}
	}
	return rows.Err()
}

// recentWeeks reads only the weeks shown, however long the history is.
func (s *SandersCashService) recentWeeks(ctx context.Context, now time.Time, index map[string]int, insights []CashInsight) error {
	tomorrow := time.Date(now.Year(), now.Month(), now.Day()+1, 0, 0, 0, 0, now.Location())
	// A day early, since stored times are in UTC.
	first := tomorrow.AddDate(0, 0, -7*insightWeeks-1).Format(time.DateOnly)
	rows, err := s.db.QueryContext(ctx, `SELECT a.member_id, t.amount, t.type, t.created_at
		FROM sanders_cash_accounts a JOIN sanders_cash_transactions t ON t.account_id = a.id AND t.created_at >= ?`, first)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var memberID, kind string
		var amount int
		var at time.Time
		if err := rows.Scan(&memberID, &amount, &kind, &at); err != nil {
			return err
		}
		i, ok := index[memberID]
		week := int(tomorrow.Sub(at.In(now.Location())) / (7 * 24 * time.Hour))
		if !ok || !at.Before(tomorrow) || week >= insightWeeks {
			continue
		}
		if amount > 0 && kind == "earn" {
			insights[i].WeeklyEarned[insightWeeks-1-week] += amount
		}
		if amount < 0 && kind == "spend" && week == 0 {
			insights[i].SpentThisWeek -= amount
		}
	}
	return rows.Err()
}

// choreStreak counts finished chore days in a row. Days without chores neither
// extend nor break it, and today only counts once everything is done.
func choreStreak(ctx context.Context, s *SandersCashService, memberID, today string) (int, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT date_key, total, completed FROM work_activity_daily
		WHERE member_id = ? AND kind = 'chore' AND total > 0 AND date_key <= ? ORDER BY date_key DESC LIMIT 366`, memberID, today)
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	streak := 0
	for rows.Next() {
		var day string
		var total, completed int
		if err := rows.Scan(&day, &total, &completed); err != nil {
			return 0, err
		}
		if completed >= total {
			streak++
		} else if day != today {
			break
		}
	}
	return streak, rows.Err()
}

type newTransaction struct {
	id, accountID, kind, reason, awardedBy, photo, createdAt string
	amount                                                   int
}

// insertTransaction and deleteTransaction keep the balance equal to the sum of
// the history. Every money change goes through one of them or UpdateTransaction.
func insertTransaction(ctx context.Context, tx *sql.Tx, t newTransaction) error {
	if t.createdAt == "" {
		t.createdAt = time.Now().UTC().Format("2006-01-02 15:04:05")
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO sanders_cash_transactions (id, account_id, amount, type, reason, awarded_by, photo_url, created_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?)`, t.id, t.accountID, t.amount, t.kind, t.reason, t.awardedBy, t.photo, t.createdAt); err != nil {
		return err
	}
	_, err := tx.ExecContext(ctx, `UPDATE sanders_cash_accounts SET balance = balance + ? WHERE id = ?`, t.amount, t.accountID)
	return err
}

func deleteTransaction(ctx context.Context, tx *sql.Tx, id string) (int, error) {
	var amount int
	var accountID string
	if err := tx.QueryRowContext(ctx, `DELETE FROM sanders_cash_transactions WHERE id = ? RETURNING amount, account_id`, id).Scan(&amount, &accountID); err != nil {
		return 0, err
	}
	_, err := tx.ExecContext(ctx, `UPDATE sanders_cash_accounts SET balance = balance - ? WHERE id = ?`, amount, accountID)
	return amount, err
}
