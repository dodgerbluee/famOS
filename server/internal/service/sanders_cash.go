package service

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

type SandersCashService struct {
	db *db.DB
}

func NewSandersCashService(database *db.DB) *SandersCashService {
	return &SandersCashService{db: database}
}

type Account struct {
	ID       string `json:"id"`
	MemberID string `json:"memberId"`
	Balance  int    `json:"balance"`
}

type AccountWithMember struct {
	Account
	MemberName  string `json:"memberName"`
	MemberColor string `json:"memberColor"`
}

type Transaction struct {
	ID        string   `json:"id"`
	AccountID string   `json:"accountId"`
	Amount    int      `json:"amount"`
	Type      string   `json:"type"`
	Reason    string   `json:"reason"`
	AwardedBy string   `json:"awardedBy"`
	PhotoURL  string   `json:"photoUrl"`
	PhotoURLs []string `json:"photoUrls"`
	CreatedAt string   `json:"createdAt"`
}

type TransactionWithNames struct {
	Transaction
	AwardedByName string `json:"awardedByName"`
}

func parsePhotoURLs(raw string) (string, []string) {
	if raw == "" {
		return "", nil
	}
	if strings.HasPrefix(raw, "[") {
		var urls []string
		if err := json.Unmarshal([]byte(raw), &urls); err == nil && len(urls) > 0 {
			return urls[0], urls
		}
		return "", nil
	}
	return raw, []string{raw}
}

func (s *SandersCashService) ListAccounts() ([]AccountWithMember, error) {
	rows, err := s.db.Query(`
		SELECT a.id, a.member_id, a.balance, m.name, m.color
		FROM sanders_cash_accounts a
		JOIN family_members m ON m.id = a.member_id
		WHERE m.role = 'kid' AND m.cash_enabled = TRUE
		ORDER BY a.balance DESC, m.name
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var accounts []AccountWithMember
	for rows.Next() {
		var a AccountWithMember
		if err := rows.Scan(&a.ID, &a.MemberID, &a.Balance, &a.MemberName, &a.MemberColor); err != nil {
			return nil, err
		}
		accounts = append(accounts, a)
	}
	return accounts, rows.Err()
}

func (s *SandersCashService) GetAccount(memberID string) (*AccountWithMember, error) {
	var a AccountWithMember
	err := s.db.QueryRow(`
		SELECT a.id, a.member_id, a.balance, m.name, m.color
		FROM sanders_cash_accounts a
		JOIN family_members m ON m.id = a.member_id
		WHERE a.member_id = ? AND m.cash_enabled = TRUE
	`, memberID).Scan(&a.ID, &a.MemberID, &a.Balance, &a.MemberName, &a.MemberColor)
	if err != nil {
		return nil, err
	}
	return &a, nil
}

// CreateTransaction books an amount now, or at the time given for an earlier day.
func (s *SandersCashService) CreateTransaction(accountID string, amount int, txType, reason, awardedBy, photoURL string, day time.Time) (*Transaction, error) {
	if txType == "spend" && amount > 0 {
		amount = -amount
	}
	if txType == "earn" && amount <= 0 {
		return nil, fmt.Errorf("an award must be more than zero")
	}

	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var balance int
	if err := tx.QueryRow(`SELECT a.balance FROM sanders_cash_accounts a
		JOIN family_members m ON m.id = a.member_id WHERE a.id = ? AND m.cash_enabled = TRUE`, accountID).Scan(&balance); err != nil {
		if err == sql.ErrNoRows {
			return nil, fmt.Errorf("Cash account is unavailable or disabled")
		}
		return nil, err
	}
	if amount < 0 && balance+amount < 0 {
		return nil, fmt.Errorf("not enough cash: the balance is %s", moneyText(tx, balance))
	}

	id := uuid.New().String()
	createdAt := ""
	if !day.IsZero() {
		createdAt = day.UTC().Format(time.RFC3339)
	}
	if err := insertTransaction(context.Background(), tx, newTransaction{
		id: id, accountID: accountID, amount: amount, kind: txType, reason: reason, awardedBy: awardedBy, photo: photoURL, createdAt: createdAt,
	}); err != nil {
		return nil, err
	}

	if err := tx.Commit(); err != nil {
		return nil, err
	}

	var t Transaction
	var rawPhoto string
	err = s.db.QueryRow(`
		SELECT id, account_id, amount, type, reason, COALESCE(awarded_by, ''), COALESCE(photo_url, ''), created_at
		FROM sanders_cash_transactions WHERE id = ?
	`, id).Scan(&t.ID, &t.AccountID, &t.Amount, &t.Type, &t.Reason, &t.AwardedBy, &rawPhoto, &t.CreatedAt)
	t.PhotoURL, t.PhotoURLs = parsePhotoURLs(rawPhoto)

	return &t, err
}

func (s *SandersCashService) DeleteTransaction(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var amount, balance int
	if err := tx.QueryRow(`SELECT t.amount, a.balance FROM sanders_cash_transactions t
		JOIN sanders_cash_accounts a ON a.id = t.account_id WHERE t.id = ?`, id).Scan(&amount, &balance); err == nil && amount > 0 && balance < amount {
		return fmt.Errorf("some of this is already spent: the balance is %s now", moneyText(tx, balance))
	}
	if _, err := deleteTransaction(context.Background(), tx, id); err != nil {
		if err == sql.ErrNoRows {
			return fmt.Errorf("transaction not found")
		}
		return err
	}
	return tx.Commit()
}

func (s *SandersCashService) UpdateTransaction(id string, amount *int, reason *string, photoURL *string) (*Transaction, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var oldAmount, balance int
	var accountID, kind string
	if err := tx.QueryRow(`SELECT t.amount, t.account_id, t.type, a.balance FROM sanders_cash_transactions t
		JOIN sanders_cash_accounts a ON a.id = t.account_id WHERE t.id = ?`, id).Scan(&oldAmount, &accountID, &kind, &balance); err != nil {
		if err == sql.ErrNoRows {
			return nil, fmt.Errorf("transaction not found")
		}
		return nil, err
	}
	newAmount := oldAmount
	if amount != nil {
		newAmount = *amount
		if kind == "spend" && newAmount > 0 {
			newAmount = -newAmount
		}
	}
	if kind == "earn" && newAmount <= 0 {
		return nil, fmt.Errorf("an award must be more than zero")
	}
	if change := newAmount - oldAmount; change < 0 && balance+change < 0 {
		return nil, fmt.Errorf("that would leave the balance below zero: it is %s now", moneyText(tx, balance))
	}
	if _, err := tx.Exec(`UPDATE sanders_cash_transactions
		SET amount = ?, reason = COALESCE(?, reason), photo_url = COALESCE(?, photo_url) WHERE id = ?`,
		newAmount, reason, photoURL, id); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE sanders_cash_accounts SET balance = balance + ? WHERE id = ?`, newAmount-oldAmount, accountID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	var t Transaction
	var rawPhoto string
	err = s.db.QueryRow(`
		SELECT id, account_id, amount, type, reason, COALESCE(awarded_by, ''), COALESCE(photo_url, ''), created_at
		FROM sanders_cash_transactions WHERE id = ?
	`, id).Scan(&t.ID, &t.AccountID, &t.Amount, &t.Type, &t.Reason, &t.AwardedBy, &rawPhoto, &t.CreatedAt)
	t.PhotoURL, t.PhotoURLs = parsePhotoURLs(rawPhoto)

	return &t, err
}

func (s *SandersCashService) GetTransactions(accountID string, limit int) ([]TransactionWithNames, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.db.Query(`
		SELECT t.id, t.account_id, t.amount, t.type, t.reason, COALESCE(t.awarded_by, ''), COALESCE(t.photo_url, ''), t.created_at,
		       COALESCE(m.name, '')
		FROM sanders_cash_transactions t
		LEFT JOIN family_members m ON m.id = t.awarded_by
		WHERE t.account_id = ?
		ORDER BY t.created_at DESC
		LIMIT ?
	`, accountID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var txns []TransactionWithNames
	for rows.Next() {
		var t TransactionWithNames
		var rawPhoto string
		if err := rows.Scan(&t.ID, &t.AccountID, &t.Amount, &t.Type, &t.Reason, &t.AwardedBy, &rawPhoto, &t.CreatedAt, &t.AwardedByName); err != nil {
			return nil, err
		}
		t.PhotoURL, t.PhotoURLs = parsePhotoURLs(rawPhoto)
		txns = append(txns, t)
	}
	return txns, rows.Err()
}

func (s *SandersCashService) GetAccountByMemberID(memberID string) (*Account, error) {
	var a Account
	err := s.db.QueryRow(`SELECT a.id, a.member_id, a.balance FROM sanders_cash_accounts a JOIN family_members m ON m.id = a.member_id WHERE a.member_id = ? AND m.cash_enabled = TRUE`, memberID).
		Scan(&a.ID, &a.MemberID, &a.Balance)
	if err != nil {
		return nil, err
	}
	return &a, nil
}
