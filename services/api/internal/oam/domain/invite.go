package domain

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"time"
)

// TokenHash is the SHA-256 hash of an invite token, hex-encoded. Only hashes are
// stored, so a leaked database never leaks a usable invitation link.
type TokenHash string

// HashInviteToken returns the TokenHash of a plain invite token.
func HashInviteToken(token string) TokenHash {
	sum := sha256.Sum256([]byte(token))
	return TokenHash(hex.EncodeToString(sum[:]))
}

// Invite is a one-time invitation token for one member. The token itself lives
// only in the invitation email; the invite stores its hash.
type Invite struct {
	ID       string
	OrgID    OrgID
	MemberID MemberID
	// TokenHash identifies the invite; the plain token is never stored.
	TokenHash TokenHash
	CreatedAt time.Time
	ExpiresAt time.Time
	UsedAt    *time.Time
	RevokedAt *time.Time
}

// NewInvite hashes token and returns the invite for member, expiring InviteTTL
// after now.
func NewInvite(id string, org OrgID, member MemberID, token string, now time.Time) Invite {
	return Invite{
		ID: id, OrgID: org, MemberID: member, TokenHash: HashInviteToken(token),
		CreatedAt: now, ExpiresAt: now.Add(InviteTTL),
	}
}

// Expired reports whether the invitation's ExpiresAt has passed.
func (i Invite) Expired(now time.Time) bool { return now.After(i.ExpiresAt) }

// Use marks a still-valid invitation used. An expired invitation yields
// ErrInviteExpired; the caller refuses used and revoked ones (ErrInvalidTransition
// is never surfaced: those links answer "not found" like unknown ones).
func (i *Invite) Use(now time.Time) error {
	if i.UsedAt != nil || i.RevokedAt != nil {
		return ErrInvalidTransition
	}
	if i.Expired(now) {
		return ErrInviteExpired
	}
	i.UsedAt = &now
	return nil
}

// Revoke invalidates the invitation — it was withdrawn or replaced by a resend.
// Revoking twice does nothing.
func (i *Invite) Revoke(now time.Time) error {
	if i.UsedAt != nil {
		return ErrInvalidTransition
	}
	if i.RevokedAt == nil {
		i.RevokedAt = &now
	}
	return nil
}

// InviteSummary is what an invited person may see before accepting: the inviting
// company, the invited email and role, and whether the invitation has expired.
type InviteSummary struct {
	Organization string
	Email        Email
	Role         Role
	Expired      bool
}

// InviteRepository persists one-time invite tokens, looked up by their hash.
type InviteRepository interface {
	// Save inserts or updates i by ID.
	Save(ctx context.Context, i Invite) error
	// ListByMember returns the member's invites, newest first.
	ListByMember(ctx context.Context, org OrgID, member MemberID) ([]Invite, error)
	// GetByTokenHash returns the invite with hash h, or ErrNotFound.
	GetByTokenHash(ctx context.Context, h TokenHash) (Invite, error)
	// MarkUsed atomically marks the invite used at at — but only while it is
	// still unused and unrevoked — and reports whether the claim succeeded.
	// It lets two concurrent acceptances race: exactly one wins.
	MarkUsed(ctx context.Context, id string, at time.Time) (bool, error)
	// OrgName returns the organization's display name, or ErrNotFound.
	OrgName(ctx context.Context, org OrgID) (string, error)
}
