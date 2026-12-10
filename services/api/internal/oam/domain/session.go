package domain

import "time"

// SessionID identifies a sign-in session.
type SessionID string

// Session is one signed-in device. Only the token's hash is stored.
type Session struct {
	ID        SessionID
	TokenHash []byte
	MemberID  MemberID
	Method    AuthMethod
	CreatedAt time.Time
	ExpiresAt time.Time
	// RevokedAt is zero while the session is live.
	RevokedAt time.Time
}

// Active reports whether the session may still authenticate at now: it has not
// been revoked and has not reached its expiry.
func (s Session) Active(now time.Time) bool {
	return s.RevokedAt.IsZero() && now.Before(s.ExpiresAt)
}

// Revoke marks the session ended at now. Revoking twice keeps the first time.
func (s *Session) Revoke(now time.Time) {
	if s.RevokedAt.IsZero() {
		s.RevokedAt = now
	}
}
