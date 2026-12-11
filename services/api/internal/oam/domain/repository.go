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

// TeamRepository persists teams, scoped per organization.
type TeamRepository interface {
	// ListByOrg returns every team of org sorted by name.
	ListByOrg(ctx context.Context, org OrgID) ([]Team, error)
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
	// RevokeByMember records that every live session of member ended at at.
	// Unknown members are a no-op, and sessions already ended keep their
	// first revocation time.
	RevokeByMember(ctx context.Context, member MemberID, at time.Time) error
}

// PolicyStore persists each organization's sign-in policy. Get returns
// DefaultAuthPolicy for an organization that has never edited it.
type PolicyStore interface {
	Get(ctx context.Context, org OrgID) (AuthPolicy, error)
	Put(ctx context.Context, org OrgID, p AuthPolicy) error
}

// BadgeFailure is the state an atomic wrong-PIN record left the badge in.
type BadgeFailure struct {
	FailedAttempts int
	LockedUntil    time.Time
	// LockedNow reports that this attempt tripped the lock. Racing attempts that
	// arrive after the lock are no-ops, so exactly one caller sees it and the
	// lockout is audited once.
	LockedNow bool
}

// BadgeStore persists one badge per member, looked up by member, QR secret hash
// or NFC UID hash.
type BadgeStore interface {
	// GetByMember returns the member's badge, or ErrNotFound.
	GetByMember(ctx context.Context, org OrgID, member MemberID) (Badge, error)
	// GetBySecretHash returns the badge carrying that QR secret hash, or ErrNotFound.
	GetBySecretHash(ctx context.Context, org OrgID, hash string) (Badge, error)
	// GetByNFCUIDHash returns the badge carrying that NFC UID hash, or ErrNotFound.
	GetByNFCUIDHash(ctx context.Context, org OrgID, hash string) (Badge, error)
	// Save inserts the badge or replaces the member's existing one (rotation).
	Save(ctx context.Context, b Badge) error
	// RecordFailure atomically counts one wrong PIN. At maxFailures consecutive
	// failures the counter resets and the badge locks for lockFor. A badge already
	// locked at now is left untouched and reports LockedNow false.
	RecordFailure(ctx context.Context, org OrgID, id BadgeID, maxFailures int, now time.Time, lockFor time.Duration) (BadgeFailure, error)
	// ResetFailures atomically clears the counter and any lock after a good PIN.
	ResetFailures(ctx context.Context, org OrgID, id BadgeID) error
}

// KioskDeviceStore persists an organization's registered tablets.
type KioskDeviceStore interface {
	// Save inserts or updates d by ID.
	Save(ctx context.Context, d KioskDevice) error
	// ListByOrg returns the active devices, oldest first.
	ListByOrg(ctx context.Context, org OrgID) ([]KioskDevice, error)
	// GetByID returns the device of org with id, or ErrNotFound.
	GetByID(ctx context.Context, org OrgID, id KioskDeviceID) (KioskDevice, error)
	// GetByTokenHash returns the device carrying that token hash, or ErrNotFound.
	GetByTokenHash(ctx context.Context, org OrgID, hash string) (KioskDevice, error)
}
