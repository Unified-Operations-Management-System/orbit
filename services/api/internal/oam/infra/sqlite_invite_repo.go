package infra

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SQLiteInviteRepository stores one-time invite tokens in the shared Orbit
// database (table `oam_invites`, see migrations/). It joins a transaction started
// with db.RunInTx.
type SQLiteInviteRepository struct{ db *sql.DB }

var _ domain.InviteRepository = (*SQLiteInviteRepository)(nil)

// NewSQLiteInviteRepository returns a repository over conn.
func NewSQLiteInviteRepository(conn *sql.DB) *SQLiteInviteRepository {
	return &SQLiteInviteRepository{db: conn}
}

const inviteColumns = `id, org_id, member_id, token_hash, created_at, expires_at, used_at, revoked_at`

// Save inserts or updates i by ID.
func (r *SQLiteInviteRepository) Save(ctx context.Context, i domain.Invite) error {
	_, err := db.Q(ctx, r.db).ExecContext(ctx, `
		INSERT INTO oam_invites (`+inviteColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (id) DO UPDATE SET
			org_id = excluded.org_id, member_id = excluded.member_id,
			token_hash = excluded.token_hash, created_at = excluded.created_at,
			expires_at = excluded.expires_at, used_at = excluded.used_at,
			revoked_at = excluded.revoked_at`,
		i.ID, string(i.OrgID), string(i.MemberID), string(i.TokenHash),
		formatTime(i.CreatedAt), formatTime(i.ExpiresAt), nullableTimePtr(i.UsedAt), nullableTimePtr(i.RevokedAt))
	if err != nil {
		return fmt.Errorf("save invite %s: %w", i.ID, err)
	}
	return nil
}

// MarkUsed atomically marks the invite used at at, but only while it is still
// unused and unrevoked; it reports whether the claim succeeded, so two racing
// acceptances cannot both take the same token.
func (r *SQLiteInviteRepository) MarkUsed(ctx context.Context, id string, at time.Time) (bool, error) {
	res, err := db.Q(ctx, r.db).ExecContext(ctx,
		`UPDATE oam_invites SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL`,
		formatTime(at), id)
	if err != nil {
		return false, fmt.Errorf("mark invite %s used: %w", id, err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("mark invite %s used: %w", id, err)
	}
	return n == 1, nil
}

// ListByMember returns the member's invites, newest first.
func (r *SQLiteInviteRepository) ListByMember(ctx context.Context, org domain.OrgID, member domain.MemberID) ([]domain.Invite, error) {
	rows, err := db.Q(ctx, r.db).QueryContext(ctx,
		`SELECT `+inviteColumns+` FROM oam_invites WHERE org_id = ? AND member_id = ? ORDER BY created_at DESC, rowid DESC`,
		string(org), string(member))
	if err != nil {
		return nil, fmt.Errorf("list invites: %w", err)
	}
	defer rows.Close()
	var out []domain.Invite
	for rows.Next() {
		i, err := scanInvite(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, i)
	}
	return out, rows.Err()
}

// GetByTokenHash returns the invite with hash h, or domain.ErrNotFound.
func (r *SQLiteInviteRepository) GetByTokenHash(ctx context.Context, h domain.TokenHash) (domain.Invite, error) {
	row := db.Q(ctx, r.db).QueryRowContext(ctx,
		`SELECT `+inviteColumns+` FROM oam_invites WHERE token_hash = ?`, string(h))
	return oneInvite(row)
}

// OrgName returns the organization's display name, or domain.ErrNotFound.
func (r *SQLiteInviteRepository) OrgName(ctx context.Context, org domain.OrgID) (string, error) {
	var name string
	err := db.Q(ctx, r.db).QueryRowContext(ctx,
		`SELECT name FROM organizations WHERE id = ?`, string(org)).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", domain.ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("organization %s name: %w", org, err)
	}
	return name, nil
}

func scanInvite(s scanner) (domain.Invite, error) {
	var (
		i                     domain.Invite
		id, org, member, hash string
		createdAt, expiresAt  string
		usedAt, revokedAt     sql.NullString
	)
	if err := s.Scan(&id, &org, &member, &hash, &createdAt, &expiresAt, &usedAt, &revokedAt); err != nil {
		return domain.Invite{}, err
	}
	created, err := time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return domain.Invite{}, fmt.Errorf("invite %s created_at: %w", id, err)
	}
	expires, err := time.Parse(time.RFC3339, expiresAt)
	if err != nil {
		return domain.Invite{}, fmt.Errorf("invite %s expires_at: %w", id, err)
	}
	i = domain.Invite{
		ID: id, OrgID: domain.OrgID(org), MemberID: domain.MemberID(member), TokenHash: domain.TokenHash(hash),
		CreatedAt: created, ExpiresAt: expires,
	}
	for _, t := range []struct {
		raw  sql.NullString
		dest **time.Time
	}{{usedAt, &i.UsedAt}, {revokedAt, &i.RevokedAt}} {
		if !t.raw.Valid {
			continue
		}
		at, err := time.Parse(time.RFC3339, t.raw.String)
		if err != nil {
			return domain.Invite{}, fmt.Errorf("invite %s timestamp: %w", id, err)
		}
		*t.dest = &at
	}
	return i, nil
}

func oneInvite(row *sql.Row) (domain.Invite, error) {
	i, err := scanInvite(row)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Invite{}, domain.ErrNotFound
	}
	return i, err
}

// nullableTimePtr formats t or SQL NULL.
func nullableTimePtr(t *time.Time) any {
	if t == nil {
		return nil
	}
	return formatTime(*t)
}
