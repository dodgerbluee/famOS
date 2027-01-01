package service

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"github.com/dodgerbluee/famOS/server/internal/db"
	"github.com/google/uuid"
)

type RewardsService struct {
	db *db.DB
}

func NewRewardsService(database *db.DB) *RewardsService {
	return &RewardsService{db: database}
}

type Reward struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Cost        int    `json:"cost"`
	ImageURL    string `json:"imageUrl"`
	Category    string `json:"category"`
	Active      bool   `json:"active"`
	CreatedAt   string `json:"createdAt"`
}

type Redemption struct {
	ID          string `json:"id"`
	RewardID    string `json:"rewardId"`
	MemberID    string `json:"memberId"`
	Status      string `json:"status"`
	RequestedAt string `json:"requestedAt"`
	ResolvedAt  string `json:"resolvedAt"`
	ResolvedBy  string `json:"resolvedBy"`
	// RequestedBy is the account that asked, which can be a wall screen.
	RequestedBy string `json:"requestedBy"`
}

type RedemptionWithDetails struct {
	Redemption
	RewardName  string `json:"rewardName"`
	RewardCost  int    `json:"rewardCost"`
	MemberName  string `json:"memberName"`
	MemberColor string `json:"memberColor"`
}

func (s *RewardsService) ListRewards(activeOnly bool) ([]Reward, error) {
	query := `SELECT id, name, description, cost, image_url, category, active, created_at FROM rewards`
	if activeOnly {
		query += ` WHERE active = TRUE`
	}
	query += ` ORDER BY category, cost`

	rows, err := s.db.Query(query)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var rewards []Reward
	for rows.Next() {
		var r Reward
		if err := rows.Scan(&r.ID, &r.Name, &r.Description, &r.Cost, &r.ImageURL, &r.Category, &r.Active, &r.CreatedAt); err != nil {
			return nil, err
		}
		rewards = append(rewards, r)
	}
	return rewards, rows.Err()
}

func (s *RewardsService) CreateReward(name, description string, cost int, imageURL, category string) (*Reward, error) {
	id := uuid.New().String()
	_, err := s.db.Exec(`
		INSERT INTO rewards (id, name, description, cost, image_url, category)
		VALUES (?, ?, ?, ?, ?, ?)
	`, id, name, description, cost, imageURL, category)
	if err != nil {
		return nil, err
	}

	var r Reward
	err = s.db.QueryRow(`SELECT id, name, description, cost, image_url, category, active, created_at FROM rewards WHERE id = ?`, id).
		Scan(&r.ID, &r.Name, &r.Description, &r.Cost, &r.ImageURL, &r.Category, &r.Active, &r.CreatedAt)
	return &r, err
}

func (s *RewardsService) UpdateReward(id string, name, description *string, cost *int, imageURL, category *string, active *bool) error {
	result, err := s.db.Exec(`UPDATE rewards SET name = COALESCE(?, name), description = COALESCE(?, description), cost = COALESCE(?, cost),
		image_url = COALESCE(?, image_url), category = COALESCE(?, category), active = COALESCE(?, active) WHERE id = ?`,
		name, description, cost, imageURL, category, active, id)
	if err != nil {
		return err
	}
	if changed, _ := result.RowsAffected(); changed == 0 {
		return sql.ErrNoRows
	}
	return nil
}

// DeleteReward retires a reward. Past redemptions still refer to it by name.
func (s *RewardsService) DeleteReward(id string) error {
	return changedOne(s.db.Exec(`UPDATE rewards SET active = FALSE WHERE id = ?`, id))
}

// RequestRedemption asks an adult to trade cash for a reward. Requests already
// waiting count against the balance, so a kid cannot promise the same money twice.
func (s *RewardsService) RequestRedemption(rewardID, memberID, requestedBy, photoURL string) (*Redemption, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	var cost int
	if err := tx.QueryRow(`SELECT cost FROM rewards WHERE id = ? AND active = TRUE`, rewardID).Scan(&cost); err != nil {
		return nil, fmt.Errorf("reward not found or inactive")
	}
	var waiting bool
	if err := tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM redemptions WHERE reward_id = ? AND member_id = ? AND status = 'pending')`,
		rewardID, memberID).Scan(&waiting); err != nil {
		return nil, err
	}
	if waiting {
		return nil, fmt.Errorf("this reward is already waiting for a parent")
	}
	var balance, promised int
	if err := tx.QueryRow(`SELECT a.balance, COALESCE((
			SELECT SUM(COALESCE(NULLIF(r.cost, 0), rw.cost)) FROM redemptions r JOIN rewards rw ON rw.id = r.reward_id
			WHERE r.member_id = a.member_id AND r.status = 'pending'), 0)
		FROM sanders_cash_accounts a JOIN family_members m ON m.id = a.member_id
		WHERE a.member_id = ? AND m.cash_enabled = TRUE`, memberID).Scan(&balance, &promised); err != nil {
		return nil, fmt.Errorf("member account not found")
	}
	if balance-promised < cost {
		if promised > 0 {
			return nil, fmt.Errorf("not enough left: %s of %s is waiting on other requests", moneyText(tx, promised), moneyText(tx, balance))
		}
		return nil, fmt.Errorf("insufficient balance: have %s, need %s", moneyText(tx, balance), moneyText(tx, cost))
	}

	id := uuid.New().String()
	if _, err := tx.Exec(`INSERT INTO redemptions (id, reward_id, member_id, status, photo_url, cost, requested_by)
		VALUES (?, ?, ?, 'pending', ?, ?, ?)`, id, rewardID, memberID, photoURL, cost, requestedBy); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return &Redemption{ID: id, RewardID: rewardID, MemberID: memberID, Status: "pending", RequestedBy: requestedBy, RequestedAt: time.Now().Format(time.RFC3339)}, nil
}

// ResolveRedemption records the decision and moves the money together, so a
// failure leaves the request pending and the balance untouched.
func (s *RewardsService) ResolveRedemption(redemptionID, resolvedBy, status string) error {
	if status != "approved" && status != "denied" {
		return fmt.Errorf("status must be approved or denied")
	}
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var memberID, currentStatus, rewardName, photo string
	var cost int
	err = tx.QueryRow(`SELECT r.member_id, r.status, COALESCE(NULLIF(r.cost, 0), rw.cost), rw.name, COALESCE(r.photo_url, '')
		FROM redemptions r JOIN rewards rw ON rw.id = r.reward_id WHERE r.id = ?`, redemptionID).
		Scan(&memberID, &currentStatus, &cost, &rewardName, &photo)
	if err != nil {
		return fmt.Errorf("redemption not found")
	}
	if currentStatus != "pending" {
		return fmt.Errorf("redemption already resolved")
	}
	if status == "approved" {
		var accountID string
		var balance int
		if err := tx.QueryRow(`SELECT a.id, a.balance FROM sanders_cash_accounts a JOIN family_members m ON m.id = a.member_id
			WHERE a.member_id = ? AND m.cash_enabled = TRUE`, memberID).Scan(&accountID, &balance); err != nil {
			return fmt.Errorf("member account not found")
		}
		if balance < cost {
			return fmt.Errorf("insufficient balance: have %s, need %s", moneyText(tx, balance), moneyText(tx, cost))
		}
		if err := insertTransaction(context.Background(), tx, newTransaction{
			id: uuid.New().String(), accountID: accountID, amount: -cost, kind: "spend",
			reason: "Redeemed: " + rewardName, awardedBy: resolvedBy, photo: photo,
		}); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`UPDATE redemptions SET status = ?, resolved_at = CURRENT_TIMESTAMP, resolved_by = NULLIF(?, '') WHERE id = ?`,
		status, resolvedBy, redemptionID); err != nil {
		return err
	}
	return tx.Commit()
}

// WithdrawRedemption removes a waiting request. People can take back what
// is for them or what they asked for; an empty memberID is any person.
func (s *RewardsService) WithdrawRedemption(id, memberID string) error {
	return changedOne(s.db.Exec(`DELETE FROM redemptions WHERE id = ?1 AND status = 'pending' AND (?2 = '' OR member_id = ?2 OR requested_by = ?2)`, id, memberID))
}

func (s *RewardsService) ListRedemptions(status string) ([]RedemptionWithDetails, error) {
	query := `
		SELECT r.id, r.reward_id, r.member_id, r.status, r.requested_at, r.requested_by,
		       COALESCE(r.resolved_at, ''), COALESCE(r.resolved_by, ''),
		       rw.name, COALESCE(NULLIF(r.cost, 0), rw.cost), m.name, m.color
		FROM redemptions r
		JOIN rewards rw ON rw.id = r.reward_id
		JOIN family_members m ON m.id = r.member_id
	`
	var args []any
	if status != "" {
		query += ` WHERE r.status = ?`
		args = append(args, status)
	}
	query += ` ORDER BY r.requested_at DESC`

	rows, err := s.db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var redemptions []RedemptionWithDetails
	for rows.Next() {
		var rd RedemptionWithDetails
		if err := rows.Scan(&rd.ID, &rd.RewardID, &rd.MemberID, &rd.Status, &rd.RequestedAt, &rd.RequestedBy,
			&rd.ResolvedAt, &rd.ResolvedBy, &rd.RewardName, &rd.RewardCost, &rd.MemberName, &rd.MemberColor); err != nil {
			return nil, err
		}
		redemptions = append(redemptions, rd)
	}
	return redemptions, rows.Err()
}
