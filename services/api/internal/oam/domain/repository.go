package domain

import (
	"context"
	"time"
)

// MemberRepository persists members, scoped per organization.
type MemberRepository interface {
	// ListByOrg returns every member of org sorted by InvitedAt, then Name.
	ListByOrg(ctx context.Context, org OrgID) ([]Member, error)
	// GetByID returns the member of org with id, or ErrNotFound.
	GetByID(ctx context.Context, org OrgID, id MemberID) (Member, error)
	// GetByEmail returns the member of org whose email is e, or ErrNotFound.
	GetByEmail(ctx context.Context, org OrgID, e Email) (Member, error)
	// Save inserts or updates m by ID.
	Save(ctx context.Context, m Member) error
}

// CredentialStore persists each member's password hash.
type CredentialStore interface {
	// GetPasswordHash returns the hash for member, or ErrNotFound.
	GetPasswordHash(ctx context.Context, member MemberID) (string, error)
	// SetPasswordHash inserts or replaces the hash for member.
	SetPasswordHash(ctx context.Context, member MemberID, hash string) error
}

// SessionStore persists sign-in sessions, looked up by the hash of their token.
type SessionStore interface {
	// Create inserts s.
	Create(ctx context.Context, s Session) error
	// GetByTokenHash returns the session whose stored token hash matches, or
	// ErrNotFound.
	GetByTokenHash(ctx context.Context, hash []byte) (Session, error)
	// Revoke records that the session ended at at. Unknown IDs are a no-op.
	Revoke(ctx context.Context, id SessionID, at time.Time) error
}

// PolicyStore persists each organization's sign-in policy. Get returns
// DefaultAuthPolicy for an organization that has never edited it.
type PolicyStore interface {
	Get(ctx context.Context, org OrgID) (AuthPolicy, error)
	Put(ctx context.Context, org OrgID, p AuthPolicy) error
}
