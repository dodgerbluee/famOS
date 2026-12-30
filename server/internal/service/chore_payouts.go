package service

import (
	"context"
	"database/sql"
	"fmt"
	"strings"

	"github.com/google/uuid"
)

// ChoreCompletionRef identifies one check-off of one chore on one day.
type ChoreCompletionRef struct {
	MemberID  string
	TaskID    int64
	Title     string
	Labels    []string
	DateKey   string
	Recurring bool
}

// ChorePayout is what a kid earned for one check-off.
type ChorePayout struct {
	Amount  int `json:"amount"`
	Balance int `json:"balance"`
}

// PayChore credits the reward for a check-off exactly once. The ledger key is
// member + task + day, so a daily chore pays every day while a repeated
// request, or the background poller seeing the same check-off, pays nothing.
// It returns nil when nothing was owed.
func (s *SandersCashService) PayChore(ctx context.Context, ref ChoreCompletionRef) (*ChorePayout, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	templateID, reward, err := choreReward(ctx, tx, ref)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	if !ref.Recurring {
		// One-time chores were paid through this log before the ledger existed.
		result, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO chore_completion_log (id, vikunja_task_id, template_id, member_id)
			VALUES (?, ?, ?, ?)`, uuid.New().String(), ref.TaskID, templateID, ref.MemberID)
		if err != nil {
			return nil, err
		}
		if added, _ := result.RowsAffected(); added == 0 {
			return nil, nil
		}
	}

	var accountID string
	err = tx.QueryRowContext(ctx, `SELECT a.id FROM sanders_cash_accounts a JOIN family_members m ON m.id = a.member_id
		WHERE a.member_id = ? AND m.cash_enabled = TRUE`, ref.MemberID).Scan(&accountID)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if reward <= 0 || accountID == "" {
		return nil, tx.Commit()
	}

	transactionID := uuid.New().String()
	result, err := tx.ExecContext(ctx, `INSERT OR IGNORE INTO chore_payouts (member_id, task_id, date_key, template_id, transaction_id)
		VALUES (?, ?, ?, ?, ?)`, ref.MemberID, ref.TaskID, ref.DateKey, templateID, transactionID)
	if err != nil {
		return nil, err
	}
	if added, _ := result.RowsAffected(); added == 0 {
		return nil, nil
	}
	if err := insertTransaction(ctx, tx, newTransaction{
		id: transactionID, accountID: accountID, amount: reward, kind: "earn", reason: "Chore completed: " + ref.Title,
	}); err != nil {
		return nil, err
	}
	payout := &ChorePayout{Amount: reward}
	if err := tx.QueryRowContext(ctx, `SELECT balance FROM sanders_cash_accounts WHERE id = ?`, accountID).Scan(&payout.Balance); err != nil {
		return nil, err
	}
	return payout, tx.Commit()
}

// ChorePayoutSpent says whether taking this chore's reward back would leave the
// kid below zero.
func (s *SandersCashService) ChorePayoutSpent(ctx context.Context, ref ChoreCompletionRef) (bool, error) {
	var spent bool
	err := s.db.QueryRowContext(ctx, `SELECT paid.amount > 0 AND account.balance < paid.amount
		FROM chore_payouts p JOIN sanders_cash_transactions paid ON paid.id = p.transaction_id
		JOIN sanders_cash_accounts account ON account.id = paid.account_id
		WHERE p.member_id = ? AND p.task_id = ? AND (? = FALSE OR p.date_key = ?)
		ORDER BY p.date_key DESC LIMIT 1`, ref.MemberID, ref.TaskID, ref.Recurring, ref.DateKey).Scan(&spent)
	if err == sql.ErrNoRows {
		return false, nil
	}
	return spent, err
}

// ReverseChorePayout takes back what a check-off paid when it is undone. Rewards
// paid before the ledger existed have no row here and are left alone.
func (s *SandersCashService) ReverseChorePayout(ctx context.Context, ref ChoreCompletionRef) (int, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()

	var dateKey, transactionID string
	err = tx.QueryRowContext(ctx, `SELECT date_key, transaction_id FROM chore_payouts
		WHERE member_id = ? AND task_id = ? AND (? = FALSE OR date_key = ?)
		ORDER BY date_key DESC LIMIT 1`, ref.MemberID, ref.TaskID, ref.Recurring, ref.DateKey).Scan(&dateKey, &transactionID)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	amount, err := deleteTransaction(ctx, tx, transactionID)
	if err != nil && err != sql.ErrNoRows { // An adult may already have removed the payment.
		return 0, err
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM chore_payouts WHERE member_id = ? AND task_id = ? AND date_key = ?`,
		ref.MemberID, ref.TaskID, dateKey); err != nil {
		return 0, err
	}
	if !ref.Recurring {
		if _, err := tx.ExecContext(ctx, `DELETE FROM chore_completion_log WHERE vikunja_task_id = ?`, ref.TaskID); err != nil {
			return 0, err
		}
	}
	return amount, tx.Commit()
}

// choreReward finds the active chore behind a Vikunja task, by saved link, by
// imported ID, then by the template label a copied task carries.
func choreReward(ctx context.Context, tx *sql.Tx, ref ChoreCompletionRef) (string, int, error) {
	candidates := []string{}
	var linked string
	err := tx.QueryRowContext(ctx, `SELECT template_id FROM chore_template_tasks WHERE member_id = ? AND vikunja_task_id = ?`,
		ref.MemberID, ref.TaskID).Scan(&linked)
	if err == nil {
		candidates = append(candidates, linked)
	} else if err != sql.ErrNoRows {
		return "", 0, err
	}
	candidates = append(candidates, fmt.Sprintf("vikunja:%d", ref.TaskID))
	for _, label := range ref.Labels {
		if id, ok := strings.CutPrefix(label, "template:"); ok {
			candidates = append(candidates, id)
		}
	}
	for _, id := range candidates {
		var reward int
		err := tx.QueryRowContext(ctx, `SELECT reward_amount FROM chore_templates WHERE id = ? AND active = TRUE
			AND EXISTS (SELECT 1 FROM json_each(assigned_members) WHERE value = ?)`, id, ref.MemberID).Scan(&reward)
		if err == nil {
			return id, reward, nil
		}
		if err != sql.ErrNoRows {
			return "", 0, err
		}
	}
	return "", 0, sql.ErrNoRows
}
