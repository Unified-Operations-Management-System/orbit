package infra

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/db"
	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// SQLiteCredentialStore stores password hashes in oam_credentials.
type SQLiteCredentialStore struct{ db *sql.DB }

var _ domain.CredentialStore = (*SQLiteCredentialStore)(nil)

// NewSQLiteCredentialStore returns a credential store over conn.
func NewSQLiteCredentialStore(conn *sql.DB) *SQLiteCredentialStore {
	return &SQLiteCredentialStore{db: conn}
}

// GetPasswordHash returns domain.ErrNotFound if the member has no password.
func (s *SQLiteCredentialStore) GetPasswordHash(ctx context.Context, member domain.MemberID) (string, error) {
	var hash string
	err := db.Q(ctx, s.db).QueryRowContext(ctx,
		`SELECT password_hash FROM oam_credentials WHERE member_id = ?`, string(member)).Scan(&hash)
	if errors.Is(err, sql.ErrNoRows) {
		return "", domain.ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("get credential %s: %w", member, err)
	}
	return hash, nil
}

// SetPasswordHash inserts or replaces the member's hash.
func (s *SQLiteCredentialStore) SetPasswordHash(ctx context.Context, member domain.MemberID, hash string) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx, `
		INSERT INTO oam_credentials (member_id, password_hash) VALUES (?, ?)
		ON CONFLICT (member_id) DO UPDATE SET password_hash = excluded.password_hash`,
		string(member), hash)
	if err != nil {
		return fmt.Errorf("set credential %s: %w", member, err)
	}
	return nil
}

// SQLiteSessionStore stores sessions in oam_sessions. Only the token hash is
// kept, never the token itself.
type SQLiteSessionStore struct{ db *sql.DB }

var _ domain.SessionStore = (*SQLiteSessionStore)(nil)

// NewSQLiteSessionStore returns a session store over conn.
func NewSQLiteSessionStore(conn *sql.DB) *SQLiteSessionStore {
	return &SQLiteSessionStore{db: conn}
}

const sessionColumns = `id, token_hash, member_id, method, created_at, expires_at, revoked_at`

// Create inserts s.
func (s *SQLiteSessionStore) Create(ctx context.Context, session domain.Session) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx, `
		INSERT INTO oam_sessions (`+sessionColumns+`) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		string(session.ID), session.TokenHash, string(session.MemberID), string(session.Method),
		formatTime(session.CreatedAt), formatTime(session.ExpiresAt), nullableTime(session.RevokedAt))
	if err != nil {
		return fmt.Errorf("create session %s: %w", session.ID, err)
	}
	return nil
}

// GetByTokenHash returns domain.ErrNotFound if no session has that hash.
func (s *SQLiteSessionStore) GetByTokenHash(ctx context.Context, hash []byte) (domain.Session, error) {
	row := db.Q(ctx, s.db).QueryRowContext(ctx,
		`SELECT `+sessionColumns+` FROM oam_sessions WHERE token_hash = ?`, hash)
	return oneSession(row)
}

// Revoke records the end of a session. The first revocation time is kept.
func (s *SQLiteSessionStore) Revoke(ctx context.Context, id domain.SessionID, at time.Time) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx,
		`UPDATE oam_sessions SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?`, formatTime(at), string(id))
	if err != nil {
		return fmt.Errorf("revoke session %s: %w", id, err)
	}
	return nil
}

// RevokeByMember records the end of every live session of a member. Sessions
// already ended keep their first revocation time; an unknown member matches
// no rows and is a no-op.
func (s *SQLiteSessionStore) RevokeByMember(ctx context.Context, member domain.MemberID, at time.Time) error {
	_, err := db.Q(ctx, s.db).ExecContext(ctx,
		`UPDATE oam_sessions SET revoked_at = ? WHERE member_id = ? AND revoked_at IS NULL`,
		formatTime(at), string(member))
	if err != nil {
		return fmt.Errorf("revoke sessions for member %s: %w", member, err)
	}
	return nil
}

func oneSession(row *sql.Row) (domain.Session, error) {
	var (
		session              domain.Session
		id, memberID, method string
		tokenHash            []byte
		createdAt, expiresAt string
		revokedAt            sql.NullString
	)
	err := row.Scan(&id, &tokenHash, &memberID, &method, &createdAt, &expiresAt, &revokedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Session{}, domain.ErrNotFound
	}
	if err != nil {
		return domain.Session{}, err
	}
	created, err := time.Parse(time.RFC3339, createdAt)
	if err != nil {
		return domain.Session{}, fmt.Errorf("session %s created_at: %w", id, err)
	}
	expires, err := time.Parse(time.RFC3339, expiresAt)
	if err != nil {
		return domain.Session{}, fmt.Errorf("session %s expires_at: %w", id, err)
	}
	session = domain.Session{
		ID: domain.SessionID(id), TokenHash: tokenHash, MemberID: domain.MemberID(memberID),
		Method: domain.AuthMethod(method), CreatedAt: created, ExpiresAt: expires,
	}
	if revokedAt.Valid {
		revoked, err := time.Parse(time.RFC3339, revokedAt.String)
		if err != nil {
			return domain.Session{}, fmt.Errorf("session %s revoked_at: %w", id, err)
		}
		session.RevokedAt = revoked
	}
	return session, nil
}

// SQLitePolicyStore stores each organization's policy as JSON in
// oam_auth_policy.
type SQLitePolicyStore struct{ db *sql.DB }

var _ domain.PolicyStore = (*SQLitePolicyStore)(nil)

// NewSQLitePolicyStore returns a policy store over conn.
func NewSQLitePolicyStore(conn *sql.DB) *SQLitePolicyStore {
	return &SQLitePolicyStore{db: conn}
}

// Get returns the default policy if the organization never edited it.
func (s *SQLitePolicyStore) Get(ctx context.Context, org domain.OrgID) (domain.AuthPolicy, error) {
	var raw string
	err := db.Q(ctx, s.db).QueryRowContext(ctx,
		`SELECT policy_json FROM oam_auth_policy WHERE org_id = ?`, string(org)).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.DefaultAuthPolicy(), nil
	}
	if err != nil {
		return domain.AuthPolicy{}, fmt.Errorf("get auth policy: %w", err)
	}
	var policy domain.AuthPolicy
	if err := json.Unmarshal([]byte(raw), &policy); err != nil {
		return domain.AuthPolicy{}, fmt.Errorf("decode auth policy for %s: %w", org, err)
	}
	return policy, nil
}

// Put replaces the organization's policy.
func (s *SQLitePolicyStore) Put(ctx context.Context, org domain.OrgID, policy domain.AuthPolicy) error {
	raw, err := json.Marshal(policy)
	if err != nil {
		return fmt.Errorf("encode auth policy for %s: %w", org, err)
	}
	_, err = db.Q(ctx, s.db).ExecContext(ctx, `
		INSERT INTO oam_auth_policy (org_id, policy_json) VALUES (?, ?)
		ON CONFLICT (org_id) DO UPDATE SET policy_json = excluded.policy_json`, string(org), string(raw))
	if err != nil {
		return fmt.Errorf("save auth policy for %s: %w", org, err)
	}
	return nil
}

func nullableTime(t time.Time) any {
	if t.IsZero() {
		return nil
	}
	return formatTime(t)
}
