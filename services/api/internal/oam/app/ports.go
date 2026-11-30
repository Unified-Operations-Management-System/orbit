package app

import (
	"context"
	"time"

	"github.com/Unified-Operations-Management-System/orbit/services/api/internal/oam/domain"
)

// Mailer delivers invitation emails.
type Mailer interface {
	SendInvite(ctx context.Context, m domain.Member, token string) error
}

// InviteTokenGenerator returns a new one-time invite token: 32 random bytes,
// base64url-encoded. The plain token goes into the invitation email; only its
// SHA-256 hash (domain.HashInviteToken) is stored.
type InviteTokenGenerator func() string

// CredentialSetter stores a member's sign-in credential. AcceptInvite calls it
// only when the accept request carries a password; the password sign-in feature
// (built separately) supplies the real implementation.
type CredentialSetter interface {
	SetPassword(ctx context.Context, memberID domain.MemberID, plain string) error
}

// NoopCredentialSetter forgets every password: the placeholder until password
// sign-in lands.
type NoopCredentialSetter struct{}

var _ CredentialSetter = NoopCredentialSetter{}

// SetPassword does nothing.
func (NoopCredentialSetter) SetPassword(context.Context, domain.MemberID, string) error { return nil }

// MailError reports that an invitation email could not be delivered after the
// invitation itself was saved (UC-OAM-01). The invitation stays valid; a resend
// retries the email.
type MailError struct{ Err error }

// Error renders the failure.
func (e *MailError) Error() string { return "send invitation email: " + e.Err.Error() }

// Unwrap returns the underlying mailer error.
func (e *MailError) Unwrap() error { return e.Err }

// Clock supplies the current time; tests substitute a fake.
type Clock interface {
	Now() time.Time
}

// SystemClock is the production Clock.
type SystemClock struct{}

// Now returns the current time in UTC.
func (SystemClock) Now() time.Time { return time.Now().UTC() }

var _ Clock = SystemClock{}

// TxRunner runs fn so that every repository call inside it commits or rolls back
// together (a member change and its audit entry).
type TxRunner interface {
	WithinTx(ctx context.Context, fn func(ctx context.Context) error) error
}

// NoTx runs fn directly, for in-memory stores in unit tests.
type NoTx struct{}

// WithinTx calls fn.
func (NoTx) WithinTx(ctx context.Context, fn func(ctx context.Context) error) error { return fn(ctx) }

// PasswordHasher hashes and verifies passwords. Hashes are stored as returned.
type PasswordHasher interface {
	Hash(password string) (string, error)
	Verify(hash, password string) bool
}

// TokenGenerator produces a new opaque session token.
type TokenGenerator interface {
	NewToken() (string, error)
}
